//! Photo Quest desktop shell: tray launcher, server supervisor, and a native
//! WebView2 window pointed at the locally served web client.

use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::Value;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

const DEFAULT_SERVER_PORT: u16 = 7837;
const DEFAULT_WEB_PORT: u16 = 7838;
const RELEASES_URL: &str = "https://github.com/yentsun/photo-quest/releases";

struct AppState {
    /// The spawned Node server process, shared so it can be killed on quit.
    server: Arc<Mutex<Option<Child>>>,
    quitting: Arc<AtomicBool>,
    launch_at_login: Arc<AtomicBool>,
    log_file: PathBuf,
    settings_path: PathBuf,
    dev: bool,
    port: u16,
}

fn is_dev() -> bool {
    cfg!(debug_assertions)
}

fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn append_log(log_file: &Path, tag: &str, message: &str) {
    if let Ok(mut file) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_file)
    {
        let _ = writeln!(file, "{} [{}] {}", now_millis(), tag, message);
    }
}

fn parse_json(raw: &str) -> Option<Value> {
    let raw = raw.trim_start_matches('\u{feff}');
    serde_json::from_str(raw).ok()
}

fn read_settings_opt(path: &Path) -> Option<Value> {
    fs::read_to_string(path).ok().and_then(|raw| parse_json(&raw))
}

fn read_settings(path: &Path) -> Value {
    read_settings_opt(path).unwrap_or_else(|| Value::Object(Default::default()))
}

fn write_settings(path: &Path, settings: &Value) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(raw) = serde_json::to_string_pretty(settings) {
        /* Write via a temp file + rename so a concurrent reader (the server's
           /library/connect) never sees a half-written file. */
        let tmp = path.with_extension("json.tmp");
        if fs::write(&tmp, raw).is_ok() {
            let _ = fs::rename(&tmp, path);
        }
    }
}

fn read_config(root: &Path) -> (u16, u16) {
    let config: Value = fs::read_to_string(root.join("config.json"))
        .ok()
        .and_then(|raw| parse_json(&raw))
        .unwrap_or_else(|| Value::Object(Default::default()));
    let server_port = config["serverPort"]
        .as_u64()
        .map(|p| p as u16)
        .unwrap_or(DEFAULT_SERVER_PORT);
    let web_port = config["webappPort"]
        .as_u64()
        .map(|p| p as u16)
        .unwrap_or(DEFAULT_WEB_PORT);
    (server_port, web_port)
}

fn wait_for_port(port: u16, attempts: u32, log_file: &Path) -> bool {
    let addr = format!("127.0.0.1:{port}");
    for attempt in 1..=attempts {
        if TcpStream::connect_timeout(&addr.parse().unwrap(), Duration::from_millis(300)).is_ok() {
            append_log(log_file, "tauri", &format!("port {port} open"));
            return true;
        }
        if attempt % 10 == 0 {
            append_log(
                log_file,
                "tauri",
                &format!("waiting for port {port} (attempt {attempt}/{attempts})"),
            );
        }
        thread::sleep(Duration::from_millis(250));
    }
    false
}

fn pipe_output(
    stream: impl std::io::Read + Send + 'static,
    log_file: PathBuf,
    tag: &'static str,
) {
    thread::spawn(move || {
        for line in BufReader::new(stream).lines().map_while(Result::ok) {
            append_log(&log_file, tag, &line);
        }
    });
}

fn spawn_server(
    dev: bool,
    root: &Path,
    resource_dir: &Path,
    settings_path: &Path,
    library_path: Option<&str>,
    log_file: &Path,
) -> std::io::Result<Child> {
    let mut command;
    let server_dir;
    if dev {
        server_dir = root.join("packages").join("server");
        command = Command::new("node");
        command
            .arg("--experimental-sqlite")
            .arg("boot.js")
            .current_dir(&server_dir)
            .env("SETTINGS_PATH", settings_path);
        if let Some(path) = library_path {
            command.env("DB_PATH", path);
        }
    } else {
        server_dir = resource_dir.join("server");
        let bin_dir = resource_dir.join("bin");
        let db_path = library_path
            .map(PathBuf::from)
            .unwrap_or_else(|| resource_dir.join("photo-quest.db"));
        command = Command::new(bin_dir.join("node.exe"));
        command
            .arg("--experimental-sqlite")
            .arg("boot.js")
            .current_dir(&server_dir)
            .env("NODE_OPTIONS", "--experimental-sqlite")
            .env("SCAN_WORKER_PATH", server_dir.join("src").join("scanWorker.js"))
            .env("FFMPEG_BIN", bin_dir.join("ffmpeg.exe"))
            .env("FFPROBE_BIN", bin_dir.join("ffprobe.exe"))
            .env("PHOTO_QUEST_HASH_BIN", bin_dir.join("photo-quest-hash.exe"))
            .env("DB_PATH", db_path)
            .env("SETTINGS_PATH", settings_path)
            .env("PHOTO_QUEST_CONFIG", resource_dir.join("config.json"));
    }

    append_log(
        log_file,
        "tauri",
        &format!("starting server in {}", server_dir.display()),
    );
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    if let Some(stdout) = child.stdout.take() {
        pipe_output(stdout, log_file.to_path_buf(), "server");
    }
    if let Some(stderr) = child.stderr.take() {
        pipe_output(stderr, log_file.to_path_buf(), "server:err");
    }
    Ok(child)
}

fn kill_server(server: &Arc<Mutex<Option<Child>>>) {
    let child = server.lock().ok().and_then(|mut slot| slot.take());
    if let Some(mut child) = child {
        #[cfg(windows)]
        {
            let pid = child.id();
            let _ = Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
        let _ = child.kill();
    }
}

fn watch_library_changes(
    app: AppHandle,
    server: Arc<Mutex<Option<Child>>>,
    quitting: Arc<AtomicBool>,
    log_file: PathBuf,
    settings_path: PathBuf,
    root_dir: PathBuf,
    resource_dir: PathBuf,
    dev: bool,
    server_port: u16,
    initial_library_path: Option<String>,
) {
    thread::spawn(move || {
        let mut last = initial_library_path;
        let mut failed_path: Option<Option<String>> = None;
        loop {
            thread::sleep(Duration::from_secs(1));
            if quitting.load(Ordering::SeqCst) {
                return;
            }
            let Some(settings) = read_settings_opt(&settings_path) else {
                continue;
            };
            let current = settings["libraryPath"].as_str().map(str::to_owned);
            if current == last {
                continue;
            }
            append_log(
                &log_file,
                "tauri",
                &format!("library changed to {current:?}; restarting server"),
            );
            kill_server(&server);
            let restarted = match spawn_server(
                dev,
                &root_dir,
                &resource_dir,
                &settings_path,
                current.as_deref(),
                &log_file,
            ) {
                Ok(child) => {
                    if let Ok(mut slot) = server.lock() {
                        *slot = Some(child);
                    }
                    if wait_for_port(server_port, 120, &log_file) {
                        true
                    } else {
                        append_log(
                            &log_file,
                            "tauri",
                            "FATAL: restarted server did not open its port",
                        );
                        false
                    }
                }
                Err(err) => {
                    append_log(
                        &log_file,
                        "tauri",
                        &format!("failed to restart server: {err}"),
                    );
                    false
                }
            };
            last = current.clone();
            if restarted {
                failed_path = None;
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    if let Some(window) = handle.get_webview_window("main") {
                        let _ = window.eval("window.location.reload()");
                    }
                });
            } else if failed_path.as_ref() != Some(&current) {
                /* Show the error once per failed path; a later setting change
                   (or re-saving the same path) retries. */
                failed_path = Some(current);
                let handle = app.clone();
                let log_path = log_file.clone();
                let _ = app.run_on_main_thread(move || {
                    handle
                        .dialog()
                        .message(format!(
                            "The Photo Quest server failed to restart.\n\nLog file:\n{}",
                            log_path.display()
                        ))
                        .title("Photo Quest failed to restart")
                        .kind(MessageDialogKind::Error)
                        .show(|_| {});
                });
            }
        }
    });
}

fn load_tray_icon(resource_dir: &Path) -> Option<tauri::image::Image<'static>> {
    let path = resource_dir.join("web").join("dist").join("logo512.png");
    let bytes = fs::read(path).ok()?;
    let image = image::load_from_memory(&bytes).ok()?.to_rgba8();
    let (width, height) = image.dimensions();
    Some(tauri::image::Image::new_owned(image.into_raw(), width, height))
}

fn build_tray_menu(app: &AppHandle, launch_at_login: bool) -> tauri::Result<Menu<tauri::Wry>> {
    let open = MenuItem::with_id(app, "open", "Open Photo Quest", true, None::<&str>)?;
    let logs = MenuItem::with_id(app, "logs", "Server Logs", true, None::<&str>)?;
    let autostart = CheckMenuItem::with_id(
        app,
        "autostart",
        "Launch at Windows start",
        !is_dev(),
        launch_at_login,
        None::<&str>,
    )?;
    let about = MenuItem::with_id(app, "about", "About", true, None::<&str>)?;
    let updates = MenuItem::with_id(app, "updates", "Check for Updates", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    Menu::with_items(
        app,
        &[
            &open,
            &logs,
            &autostart,
            &about,
            &updates,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )
}

fn create_main_window(app: &AppHandle, port: u16) -> Result<(), String> {
    let url: tauri::Url = format!("http://127.0.0.1:{port}")
        .parse()
        .map_err(|e| format!("invalid app url: {e}"))?;
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
        .title("Photo Quest")
        .inner_size(1280.0, 860.0)
        .min_inner_size(800.0, 600.0)
        .build()
        .map_err(|e| format!("failed to create window: {e}"))?;
    window.show().map_err(|e| e.to_string())?;
    let _ = window.set_focus();
    Ok(())
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    } else {
        let state = app.state::<AppState>();
        if let Err(err) = create_main_window(app, state.port) {
            append_log(&state.log_file, "tauri", &format!("failed to open window: {err}"));
        }
    }
}

fn refresh_tray_menu(app: &AppHandle) {
    let state = app.state::<AppState>();
    let enabled = state.launch_at_login.load(Ordering::SeqCst);
    if let Ok(menu) = build_tray_menu(app, enabled) {
        if let Some(tray) = app.tray_by_id("tray") {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

fn handle_menu_event(app: &AppHandle, id: &str) {
    match id {
        "open" => show_main_window(app),
        "logs" => {
            let state = app.state::<AppState>();
            let _ = app
                .opener()
                .open_path(state.log_file.to_string_lossy(), None::<&str>);
        }
        "about" => {
            let state = app.state::<AppState>();
            app.dialog()
                .message(format!(
                    "Photo Quest v{}\n\n{}",
                    app.package_info().version,
                    if state.dev {
                        "Development build"
                    } else {
                        "Tauri + WebView2"
                    }
                ))
                .title("About Photo Quest")
                .kind(MessageDialogKind::Info)
                .blocking_show();
        }
        "updates" => {
            let _ = app.opener().open_url(RELEASES_URL, None::<&str>);
        }
        "autostart" => {
            let state = app.state::<AppState>();
            if state.dev {
                return;
            }
            let autolaunch = app.autolaunch();
            let enable = !state.launch_at_login.load(Ordering::SeqCst);
            let result = if enable {
                autolaunch.enable()
            } else {
                autolaunch.disable()
            };
            match result {
                Ok(()) => {
                    state.launch_at_login.store(enable, Ordering::SeqCst);
                    let mut settings = read_settings(&state.settings_path);
                    if let Some(obj) = settings.as_object_mut() {
                        obj.insert("launchAtLogin".into(), Value::Bool(enable));
                    }
                    write_settings(&state.settings_path, &settings);
                    append_log(
                        &state.log_file,
                        "tauri",
                        &format!("launchAtLogin set to {enable}"),
                    );
                    refresh_tray_menu(app);
                }
                Err(err) => append_log(
                    &state.log_file,
                    "tauri",
                    &format!("failed to update launchAtLogin: {err}"),
                ),
            }
        }
        "quit" => {
            let state = app.state::<AppState>();
            state.quitting.store(true, Ordering::SeqCst);
            kill_server(&state.server);
            app.exit(0);
        }
        _ => {}
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let dev = is_dev();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                if !state.quitting.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(move |app| {
            let app_data = std::env::var("APPDATA")
                .map(|dir| PathBuf::from(dir).join("Photo Quest"))
                .unwrap_or_else(|_| {
                    app.path()
                        .app_config_dir()
                        .unwrap_or_else(|_| PathBuf::from("."))
                });
            let _ = fs::create_dir_all(app_data.join("logs"));
            let log_file = app_data.join("logs").join("photo-quest.log");
            let settings_path = app_data.join("settings.json");

            let resource_dir = app.path().resource_dir()?;
            let root_dir = if dev {
                PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                    .join("..")
                    .join("..")
                    .join("..")
            } else {
                resource_dir.clone()
            };

            let (server_port, web_port) = read_config(&root_dir);
            let window_port = if dev { web_port } else { server_port };

            let settings = read_settings(&settings_path);
            let library_path = settings["libraryPath"].as_str().map(str::to_owned);
            let initial_library_path = library_path.clone();
            let wanted_autostart = settings["launchAtLogin"].as_bool().unwrap_or(false);

            append_log(
                &log_file,
                "tauri",
                &format!(
                    "starting — dev={dev} resourceDir={} settingsPath={}",
                    resource_dir.display(),
                    settings_path.display()
                ),
            );

            let child = match spawn_server(
                dev,
                &root_dir,
                &resource_dir,
                &settings_path,
                library_path.as_deref(),
                &log_file,
            ) {
                Ok(child) => child,
                Err(err) => {
                    append_log(
                        &log_file,
                        "tauri",
                        &format!("FATAL: failed to start Photo Quest server: {err}"),
                    );
                    app.dialog()
                        .message(format!(
                            "The Photo Quest server could not be started.\n\n{err}\n\nLog file:\n{}",
                            log_file.display()
                        ))
                        .title("Photo Quest failed to start")
                        .kind(MessageDialogKind::Error)
                        .blocking_show();
                    return Err(format!("failed to start Photo Quest server: {err}").into());
                }
            };

            let server = Arc::new(Mutex::new(Some(child)));
            let quitting = Arc::new(AtomicBool::new(false));
            let launch_at_login = Arc::new(AtomicBool::new(false));

            app.manage(AppState {
                server: server.clone(),
                quitting: quitting.clone(),
                launch_at_login: launch_at_login.clone(),
                log_file: log_file.clone(),
                settings_path: settings_path.clone(),
                dev,
                port: window_port,
            });

            if !dev && wanted_autostart {
                let _ = app.autolaunch().enable();
            }
            let autostart_active = if dev {
                false
            } else {
                app.autolaunch().is_enabled().unwrap_or(false)
            };
            launch_at_login.store(autostart_active, Ordering::SeqCst);

            let tray_menu = build_tray_menu(app.handle(), autostart_active)?;
            let tray_icon = load_tray_icon(&resource_dir)
                .or_else(|| app.default_window_icon().cloned())
                .ok_or("missing default window icon")?;
            TrayIconBuilder::with_id("tray")
                .icon(tray_icon)
                .tooltip(format!("Photo Quest v{}", app.package_info().version))
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| handle_menu_event(app, event.id().as_ref()))
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                })
                .build(app)?;

            watch_library_changes(
                app.handle().clone(),
                server.clone(),
                quitting.clone(),
                log_file.clone(),
                settings_path.clone(),
                root_dir.clone(),
                resource_dir.clone(),
                dev,
                server_port,
                initial_library_path,
            );

            let handle = app.handle().clone();
            let quitting_for_thread = quitting.clone();
            let log_file_for_thread = log_file.clone();
            let start_minimized = std::env::args().any(|arg| arg == "--minimized");
            thread::spawn(move || {
                let ready = if dev {
                    wait_for_port(web_port, 120, &log_file_for_thread)
                        && wait_for_port(server_port, 120, &log_file_for_thread)
                } else {
                    wait_for_port(server_port, 120, &log_file_for_thread)
                };
                if !ready {
                    append_log(
                        &log_file_for_thread,
                        "tauri",
                        "FATAL: server did not start in time",
                    );
                    let handle_for_error = handle.clone();
                    let log_for_error = log_file_for_thread.clone();
                    let _ = handle.run_on_main_thread(move || {
                        let state = handle_for_error.state::<AppState>();
                        state.quitting.store(true, Ordering::SeqCst);
                        kill_server(&state.server);
                        handle_for_error
                            .dialog()
                            .message(format!(
                                "The Photo Quest server did not start in time.\n\nLog file:\n{}",
                                log_for_error.display()
                            ))
                            .title("Photo Quest failed to start")
                            .kind(MessageDialogKind::Error)
                            .blocking_show();
                        handle_for_error.exit(1);
                    });
                    return;
                }
                if quitting_for_thread.load(Ordering::SeqCst) {
                    return;
                }
                if start_minimized {
                    append_log(&log_file_for_thread, "tauri", "starting minimized to tray");
                    return;
                }
                let handle_for_main = handle.clone();
                let log_for_error = log_file_for_thread.clone();
                let _ = handle.run_on_main_thread(move || {
                    if let Err(err) = create_main_window(&handle_for_main, window_port) {
                        append_log(&log_for_error, "tauri", &format!("FATAL: {err}"));
                    }
                });
            });

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Photo Quest")
        .run(|app_handle, event| {
            if let RunEvent::Exit = event {
                let state = app_handle.state::<AppState>();
                state.quitting.store(true, Ordering::SeqCst);
                kill_server(&state.server);
            }
        });
}
