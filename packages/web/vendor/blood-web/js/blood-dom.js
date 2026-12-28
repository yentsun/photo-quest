// blood-dom.js — dependency-free BWOP v1 DOM-patch microkernel,
// Tier 1 declarative ClientOps, Tier 2 lazy zero-import WASM islands, and Live SSE client.
const MAGIC = 0x504f5742; // "BWOP" LE
const SVG_NS = "http://www.w3.org/2000/svg";
const td = new TextDecoder("utf-8", { ignoreBOM: true });
const te = new TextEncoder();
const liveIslands = new Set();
const instanceCache = new Map();
const hookModuleCache = new Map();
const docBooters = new WeakMap();
const docSticky = new WeakMap();
const lanes = new WeakMap();
let earlyClickOff = null;
let sawNestedIsland = false;

// Host notification kinds (OP_CMD replies / subscriptions -> bw_notify).
const HOST_RAF = 1;
const HOST_TIMEOUT = 2;
const HOST_FETCH_OK = 3;
const HOST_FETCH_ERR = 4;
const HOST_RESIZE = 5;
const HOST_VISIBLE = 6;
const HOST_MEDIA = 7;
const HOST_VISIBILITY_CHANGE = 8;
const HOST_POPSTATE = 9;
const HOST_STORAGE = 10;
const HOST_MEASURE = 11;
const HOST_FONTS_READY = 12;
const HOST_WINDOW_RESIZE = 13;
const HOST_WINDOW_KEY = 14;
const HOST_CUSTOM = 15;
const HOST_GPU_CONTEXT_LOST = 16;
const HOST_WINDOW_SCROLL = 17;
const HOST_WINDOW_BLUR = 18;
const HOST_AUDIO_MSG = 19;
const HOST_PORT = 20;

const TRAP_NAMES = [
  "", "integer_overflow", "division_by_zero", "shift_out_of_bounds", "bounds_check",
  "requires_violation", "ensures_violation", "arena_out_of_memory", "step_budget_exceeded",
  "assertion_failed", "utf8_boundary", "heap_budget_exceeded", "callback_off_thread",
  "host_memory_limit", "host_depth_limit", "buffer_copy_budget_exceeded", "host_step_limit",
  "empty_read", "use_after_free", "double_free", "change_under_view", "deadlock",
];

function callWasm(ex, label, fn) {
  try {
    return fn();
  } catch (err) {
    if (typeof ex?.__blood_last_trap_ptr === "function" && ex.memory) {
      const ptr = ex.__blood_last_trap_ptr() >>> 0;
      const buf = ex.memory.buffer;
      if (ptr && ptr + 16 <= buf.byteLength) {
        const dv = new DataView(buf, ptr, 16);
        const kind = dv.getUint32(0, true);
        const exprId = dv.getInt32(4, true);
        const fnWord = dv.getUint32(8, true);
        const fnLen = dv.getUint32(12, true);
        if (kind || exprId || fnWord || fnLen) {
          const name = kind === 255 ? "unhandled_fail" : (TRAP_NAMES[kind] || `unknown_${kind}`);
          const fnName = fnLen > 0 && fnWord + fnLen <= buf.byteLength
            ? td.decode(new Uint8Array(buf, fnWord, fnLen))
            : "";
          const where = fnName ? ` in ${fnName}` : fnWord ? ` (fn #${fnWord})` : "";
          const msg = `blood-dom: WASM trap [${label}] ${name} (kind=${kind}) expr=${exprId}${where}`;
          console.error(msg, err);
          throw new Error(msg, { cause: err });
        }
      }
    }
    throw err;
  }
}

function isPlainLink(el, target) {
  const a = target?.closest?.("a[href]");
  return !!(a && (a === el || el.contains?.(a)));
}

const EVENTS = {
  1: "click", 2: "input", 3: "submit", 4: "change", 5: "keydown", 6: "focus", 7: "blur",
  8: "keyup", 9: "pointerdown", 10: "pointermove", 11: "pointerup", 12: "pointercancel",
  13: "pointerenter", 14: "pointerleave", 15: "lostpointercapture", 16: "wheel",
  17: "scroll", 18: "copy", 19: "select",
};
const CAPTURE_EVENTS = new Set([6, 7, 13, 14, 17]);
const RAW_TEXT_TAG = /^(textarea|title|option|style|script)$/i;

export function decodeBase64(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function round2(v) {
  return Math.round(num(v) * 100) / 100;
}

function modBits(ev) {
  return (ev?.shiftKey ? 1 : 0) | (ev?.ctrlKey ? 2 : 0) | (ev?.altKey ? 4 : 0) | (ev?.metaKey ? 8 : 0);
}

function eventPayload(kind, ev, el) {
  const t = ev?.target;
  if (kind === 1) return `${modBits(ev)},${num(ev?.button)}`;
  if (kind === 2 || kind === 4) {
    if (t && t.type === "checkbox") return t.checked ? "1" : "0";
    return t && typeof t.value === "string" ? t.value : "";
  }
  if (kind === 5 || kind === 8) {
    return `${ev?.key || ""}\t${ev?.code || ""}\t${modBits(ev)}\t${ev?.repeat ? 1 : 0}\t${ev?.isComposing ? 1 : 0}`;
  }
  if (kind === 3 && t && typeof FormData !== "undefined" && t.tagName === "FORM") {
    try { return new URLSearchParams(new FormData(t)).toString(); } catch { return ""; }
  }
  if (kind >= 9 && kind <= 15) {
    const cur = el || t;
    const rect = cur && typeof cur.getBoundingClientRect === "function"
      ? cur.getBoundingClientRect()
      : { left: 0, top: 0, width: 0, height: 0 };
    const cx = num(ev?.clientX);
    const cy = num(ev?.clientY);
    return `${round2(cx - num(rect.left))},${round2(cy - num(rect.top))},${cx},${cy},${num(rect.width)},${num(rect.height)},${num(ev?.pointerId)},${num(ev?.buttons)},${modBits(ev)}`;
  }
  if (kind === 16) {
    return `${num(ev?.deltaX)},${num(ev?.deltaY)},${num(ev?.deltaMode)},${modBits(ev)}`;
  }
  if (kind === 17) {
    const n = t || el;
    return `${num(n?.scrollTop)},${num(n?.scrollLeft)},${num(n?.scrollHeight)},${num(n?.clientHeight)}`;
  }
  return "";
}

export function createHost(root, onEvent, doc = root.ownerDocument, onCmd, onNotify) {
  const nodes = new Map([[0, root]]);
  const attached = new Map(); // kind -> root listener
  const templates = new Map(); // tplId -> { proto, hasHook, hasIsland }
  const activeHooks = new Map(); // el -> { name, hook, ctx, mounted, dead }
  let adoptMap = null;
  let adoptFallback = false;

  function destroyHook(el) {
    const rec = activeHooks.get(el);
    if (!rec) return;
    rec.dead = true;
    activeHooks.delete(el);
    if (rec.mounted) rec.hook?.destroyed?.(el, rec.ctx);
  }

  function destroyAllHooks() {
    if (activeHooks.size === 0) return;
    for (const el of [...activeHooks.keys()]) destroyHook(el);
  }

  function mountHook(el) {
    const name = el.getAttribute?.("data-bw-hook");
    const prev = activeHooks.get(el);
    if (!name) { if (prev) destroyHook(el); return false; }
    if (prev && prev.name === name && !prev.dead) return false;
    if (prev) destroyHook(el);
    const ctx = {
      push(event, data = "") {
        onNotify?.(HOST_PORT, 0, `${el.id || ""}\n${event}\n${data}`);
      },
    };
    const rec = { name, hook: null, ctx, mounted: false, dead: false };
    activeHooks.set(el, rec);
    const win = doc?.defaultView || (typeof window !== "undefined" ? window : undefined);
    const sync = win?.__bw_hooks?.[name];
    if (sync) {
      rec.hook = sync;
      rec.mounted = true;
      sync.mounted?.(el, ctx);
      return true;
    }
    const src = el.getAttribute?.("data-bw-hook-src");
    if (!src) { activeHooks.delete(el); return false; }
    let p = hookModuleCache.get(src);
    if (!p) {
      p = import(src);
      p.catch(() => { if (hookModuleCache.get(src) === p) hookModuleCache.delete(src); });
      hookModuleCache.set(src, p);
    }
    p.then((mod) => {
      if (rec.dead || activeHooks.get(el) !== rec) return;
      const h = mod?.default || mod?.[name] || mod;
      if (!h) { activeHooks.delete(el); return; }
      rec.hook = h;
      rec.mounted = true;
      h.mounted?.(el, ctx);
    }).catch((err) => {
      if (activeHooks.get(el) === rec) activeHooks.delete(el);
      console.error(`blood-dom: failed to load hook "${name}" from ${src}`, err);
    });
    return true;
  }

  function adoptEl(id) {
    if (!adoptMap) {
      adoptMap = new Map();
      let elCount = 0;
      if (typeof root.querySelectorAll === "function") {
        for (const el of root.querySelectorAll("[data-b]")) {
          const b = el.getAttribute?.("data-b");
          if (b != null && b !== "") {
            adoptMap.set(Number(b), el);
            elCount++;
          }
        }
      }
      const markers = [];
      const markerRe = /^b:(\d+)$/;
      const consider = (c) => {
        const data = c.data ?? c.nodeValue ?? "";
        const m = markerRe.exec(data);
        if (m) markers.push([Number(m[1]), c]);
      };
      if (typeof doc?.createTreeWalker === "function") {
        const walker = doc.createTreeWalker(root, 128);
        let c = walker.nextNode();
        while (c) {
          if (c !== root) consider(c);
          c = walker.nextNode();
        }
      } else {
        const walk = (node) => {
          const kids = node.childNodes || node.children || [];
          for (let i = 0; i < kids.length; i++) {
            const c = kids[i];
            if (c.nodeType === 8) consider(c);
            else if (c.childNodes || c.children) walk(c);
          }
        };
        walk(root);
      }
      for (const [mid, comment] of markers) {
        const next = comment.nextSibling;
        let tn;
        if (next && next.nodeType === 3) {
          tn = next;
        } else {
          tn = doc.createTextNode("");
          comment.parentNode?.insertBefore(tn, next || null);
        }
        adoptMap.set(mid, tn);
        comment.parentNode?.removeChild(comment);
      }
      adoptFallback = elCount === 0;
    }
    let el = adoptMap.get(id);
    if (!el && adoptFallback && typeof root.querySelector === "function") {
      el = root.querySelector(`[data-b="${id}"]`);
      if (el) adoptMap.set(id, el);
    }
    if (!el) {
      // Raw-text elements cannot hold a `b:` marker; their text is the only child, numbered right after them.
      const par = adoptMap.get(id - 1);
      if (par && RAW_TEXT_TAG.test(par.tagName || "")) {
        el = par.firstChild || par.appendChild(doc.createTextNode(""));
        adoptMap.set(id, el);
      }
    }
    return el;
  }

  function dropSubtree(n) {
    if (activeHooks.size > 0) destroyHook(n);
    if (n.__bid !== undefined) nodes.delete(n.__bid);
    if (n.firstChild !== undefined) {
      for (let c = n.firstChild; c; c = c.nextSibling) dropSubtree(c);
    } else {
      const kids = n.childNodes || n.children;
      if (kids) for (let i = 0; i < kids.length; i++) dropSubtree(kids[i]);
    }
  }

  function assignSeq(node, did) {
    node.__bid = did;
    nodes.set(did++, node);
    if (node.firstChild !== undefined) {
      for (let c = node.firstChild; c; c = c.nextSibling) did = assignSeq(c, did);
    } else {
      const kids = node.childNodes || node.children;
      if (kids) for (let i = 0; i < kids.length; i++) did = assignSeq(kids[i], did);
    }
    return did;
  }

  // The slot `el` is bound to right now, or undefined once a patch has unbound or removed it.
  function slotOf(el, kind) {
    const id = el.__bid;
    return id !== undefined && nodes.get(id) === el ? el.__bl?.[kind] : undefined;
  }

  function ensureDelegated(kind) {
    if (attached.has(kind)) return;
    const name = EVENTS[kind];
    if (!name) return;
    // Browsers send enter/leave/scroll to each element separately, so ancestors must not receive a child's event.
    const targetOnly = kind === 13 || kind === 14 || kind === 17;
    const onRoot = (ev) => {
      let cur = ev.target;
      while (cur && cur !== root.parentNode) {
        const slot = slotOf(cur, kind);
        if (slot !== undefined) {
          if (kind === 3 && ev.preventDefault) ev.preventDefault();
          onEvent(slot, kind, eventPayload(kind, ev, cur), ev, cur);
          return;
        }
        if (targetOnly) return;
        cur = cur.parentNode;
      }
    };
    attached.set(kind, onRoot);
    root.addEventListener(name, onRoot, CAPTURE_EVENTS.has(kind));
  }

  function detach() {
    destroyAllHooks();
    for (const [kind, onRoot] of attached) root.removeEventListener?.(EVENTS[kind], onRoot, CAPTURE_EVENTS.has(kind));
    attached.clear();
  }

  function apply(bytes, currentEvent) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.byteLength < 16 || dv.getUint32(0, true) !== MAGIC) {
      throw new Error("blood-dom: bad BWOP header");
    }
    const ver = dv.getUint16(4, true);
    if (ver !== 1) throw new Error(`blood-dom: unsupported BWOP v${ver}`);
    const flags = dv.getUint16(6, true);
    const opsLen = dv.getUint32(8, true);
    const strLen = dv.getUint32(12, true);
    const opsEnd = 16 + opsLen;
    if (opsEnd + strLen > bytes.byteLength) throw new Error("blood-dom: truncated frame");
    const utf16 = (flags & 4) !== 0;
    const strBytes = bytes.subarray(opsEnd, opsEnd + strLen);
    const cmdBytes = utf16 ? bytes.subarray(opsEnd + strLen) : strBytes;
    let decodedAll = null;
    if (utf16) {
      decodedAll = strLen > 0 ? td.decode(strBytes) : "";
    } else if ((flags & 3) === 0 && strLen > 0) {
      const all = td.decode(strBytes);
      if (all.length === strLen) decodedAll = all;
    }
    const str = (off, len) => {
      if (len === 0) return "";
      if (decodedAll !== null) return decodedAll.slice(off, off + len);
      if (len <= 16) {
        let s = "";
        let ascii = true;
        for (let i = 0; i < len; i++) {
          const b = strBytes[off + i];
          if (b >= 0x80) { ascii = false; break; }
          s += String.fromCharCode(b);
        }
        if (ascii) return s;
      }
      return td.decode(strBytes.subarray(off, off + len));
    };

    let p = 16;
    const u = () => {
      let v = 0, s = 0, b;
      do { b = bytes[p++]; v |= (b & 127) << s; s += 7; } while (b & 128);
      return v >>> 0;
    };

    adoptMap = null;
    const cmds = [];
    const missing = [];
    const hookPending = new Set();
    const hookDirty = new Set();
    const markDirty = (el) => { if (activeHooks.size > 0 && activeHooks.get(el)?.mounted) hookDirty.add(el); };
    const enqueueHooks = (clone) => {
      if (clone.getAttribute?.("data-bw-hook")) hookPending.add(clone);
      if (typeof clone.querySelectorAll === "function") {
        for (const h of clone.querySelectorAll("[data-bw-hook]")) hookPending.add(h);
      }
    };
    let count = 0;
    while (p < opsEnd) {
      const op = bytes[p++];
      count++;
      switch (op) {
        case 1: { // CREATE_EL
          const id = u(), el = doc.createElement(str(u(), u()));
          el.__bid = id; nodes.set(id, el); break;
        }
        case 2: { // CREATE_TEXT
          const id = u(), tn = doc.createTextNode(str(u(), u()));
          tn.__bid = id; nodes.set(id, tn); break;
        }
        case 3: { // SET_TEXT
          const n = nodes.get(u()), text = str(u(), u());
          if (n) n.textContent = text; break;
        }
        case 4: { // SET_ATTR
          const n = nodes.get(u()), k = str(u(), u()), v = str(u(), u());
          if (n) {
            if (k === "class" && typeof n.className === "string") n.className = v;
            else n.setAttribute(k, v);
            if (k === "data-bw-hook") hookPending.add(n);
            else {
              if (k === "data-bw-island") sawNestedIsland = true;
              markDirty(n);
            }
          }
          break;
        }
        case 5: { // REMOVE_ATTR
          const n = nodes.get(u()), k = str(u(), u());
          if (n) {
            n.removeAttribute(k);
            if (k === "data-bw-hook") hookPending.add(n); else markDirty(n);
          }
          break;
        }
        case 6: { // APPEND
          const par = nodes.get(u()), ch = nodes.get(u());
          if (par && ch) par.appendChild(ch); break;
        }
        case 7: { // INSERT_BEFORE (uses state-preserving moveBefore when supported)
          const par = nodes.get(u()), ch = nodes.get(u()), ref = nodes.get(u());
          if (par && ch) {
            if (par.moveBefore && ch.isConnected && ref?.isConnected) par.moveBefore(ch, ref);
            else par.insertBefore(ch, ref || null);
          }
          break;
        }
        case 8: { // REMOVE
          const id = u(), n = nodes.get(id);
          if (n && n.parentNode) n.parentNode.removeChild(n);
          if (n) dropSubtree(n);
          nodes.delete(id); break;
        }
        case 9: { // BIND_EVENT
          const el = nodes.get(u()), kind = bytes[p++], slot = u();
          if (el) {
            if (!el.__bl) el.__bl = {};
            el.__bl[kind] = slot;
          }
          ensureDelegated(kind); break;
        }
        case 10: { // UNBIND_EVENT
          const el = nodes.get(u()), kind = bytes[p++];
          if (el?.__bl) delete el.__bl[kind];
          break;
        }
        case 11: { // SET_PROP_BOOL
          const n = nodes.get(u()), k = str(u(), u()), v = bytes[p++] !== 0;
          if (n) { if (n[k] !== v) n[k] = v; markDirty(n); }
          break;
        }
        case 12: { // CLEAR_ROOT
          destroyAllHooks();
          hookPending.clear(); hookDirty.clear();
          root.textContent = "";
          nodes.clear(); nodes.set(0, root); root.__bl = undefined; adoptMap = null; break;
        }
        case 13: { // ADOPT
          const id = u();
          const el = adoptEl(id);
          if (el) {
            el.__bid = id; nodes.set(id, el);
            if (el.getAttribute?.("data-bw-hook")) hookPending.add(el);
          } else missing.push(id);
          break;
        }
        case 14: { // CREATE_SVG
          const id = u(), el = doc.createElementNS(SVG_NS, str(u(), u()));
          el.__bid = id; nodes.set(id, el); break;
        }
        case 15: { // SET_PROP_STR
          const n = nodes.get(u()), k = str(u(), u());
          let v = str(u(), u());
          if (n) {
            if (n[k] !== v) {
              if (decodedAll !== null && v.length >= 13 && strLen > 1024 && !(k === "value" && /^(INPUT|TEXTAREA|SELECT|OPTION)$/i.test(n.tagName || ""))) {
                v = td.decode(te.encode(v));
              }
              n[k] = v;
            }
            markDirty(n);
          }
          break;
        }
        case 16: { // SET_HTML_TRUSTED
          const n = nodes.get(u()), html = str(u(), u());
          if (n) {
            if (html.includes("data-bw-island")) sawNestedIsland = true;
            n.innerHTML = html;
          }
          break;
        }
        case 17: { // SET_BOOL_ATTR
          const n = nodes.get(u()), k = str(u(), u());
          if (n) n.setAttribute(k, ""); break;
        }
        case 18: { // SET_STYLE
          const n = nodes.get(u()), prop = str(u(), u()), val = str(u(), u());
          if (n?.style?.setProperty) n.style.setProperty(prop, val);
          break;
        }
        case 19: { // REMOVE_STYLE
          const n = nodes.get(u()), prop = str(u(), u());
          if (n?.style?.removeProperty) n.style.removeProperty(prop);
          break;
        }
        case 20: { // FOCUS
          const n = nodes.get(u());
          if (typeof n?.focus === "function") n.focus();
          break;
        }
        case 21: { // BLUR
          const n = nodes.get(u());
          if (typeof n?.blur === "function") n.blur();
          break;
        }
        case 22: { // SCROLL_INTO_VIEW
          const n = nodes.get(u()), smooth = bytes[p++] !== 0;
          if (typeof n?.scrollIntoView === "function") {
            n.scrollIntoView({ behavior: smooth ? "smooth" : "auto" });
          }
          break;
        }
        case 23: { // SET_POINTER_CAPTURE
          const n = nodes.get(u()), pid = u();
          if (typeof n?.setPointerCapture === "function") {
            try { n.setPointerCapture(pid); } catch {}
          }
          break;
        }
        case 24: { // RELEASE_POINTER_CAPTURE
          const n = nodes.get(u()), pid = u();
          if (typeof n?.releasePointerCapture === "function") {
            try { n.releasePointerCapture(pid); } catch {}
          }
          break;
        }
        case 25: { // PREVENT_DEFAULT
          currentEvent?.preventDefault?.();
          break;
        }
        case 26: { // STOP_PROPAGATION
          currentEvent?.stopPropagation?.();
          break;
        }
        case 27: { // CMD
          const cmdKind = bytes[p++], reqId = u(), off = u(), len = u();
          if (off + len > cmdBytes.byteLength) throw new Error("blood-dom: truncated cmd");
          cmds.push([cmdKind, reqId, cmdBytes.subarray(off, off + len)]);
          break;
        }
        case 28: { // DEF_TEMPLATE
          const id = u(), html = str(u(), u());
          const t = doc.createElement("template");
          t.innerHTML = html;
          templates.set(id, {
            proto: t.content ? t.content.firstChild : t.firstChild,
            hasHook: html.includes("data-bw-hook"),
            hasIsland: html.includes("data-bw-island"),
          });
          break;
        }
        case 29: { // CLONE_TEMPLATE
          const id = u(), n = u();
          const entry = templates.get(id);
          const clone = entry?.proto ? entry.proto.cloneNode(true) : null;
          for (let i = 0; i < n; i++) {
            const did = u(), depth = bytes[p++];
            let cur = clone;
            for (let d = 0; d < depth; d++) {
              const idx = u();
              cur = cur ? (cur.childNodes || cur.children)?.[idx] : null;
            }
            if (cur) { cur.__bid = did; nodes.set(did, cur); }
          }
          if (clone) {
            if (entry.hasHook) enqueueHooks(clone);
            if (entry.hasIsland) sawNestedIsland = true;
          }
          break;
        }
        case 30: { // CLEAR_CHILDREN
          const n = nodes.get(u());
          if (!n) break;
          if (n === root) {
            destroyAllHooks();
            hookPending.clear(); hookDirty.clear();
            root.textContent = "";
            nodes.clear(); nodes.set(0, root); root.__bl = undefined; adoptMap = null;
          } else {
            if (n.firstChild !== undefined) {
              for (let c = n.firstChild; c; c = c.nextSibling) dropSubtree(c);
            } else {
              const kids = n.childNodes || n.children;
              if (kids) for (let i = 0; i < kids.length; i++) dropSubtree(kids[i]);
            }
            n.textContent = "";
          }
          break;
        }
        case 31: { // CLONE_SEQ
          const id = u(), did = u();
          const entry = templates.get(id);
          const clone = entry?.proto ? entry.proto.cloneNode(true) : null;
          if (clone) {
            assignSeq(clone, did);
            if (entry.hasHook) enqueueHooks(clone);
            if (entry.hasIsland) sawNestedIsland = true;
          }
          break;
        }
        default:
          throw new Error(`blood-dom: unknown op ${op}`);
      }
    }
    if (missing.length > 0) {
      const ids = missing.slice(0, 5).join(", ") + (missing.length > 5 ? ", …" : "");
      console.warn(`blood-dom: island "${root.getAttribute?.("data-bw-island") || ""}" found no server-rendered node for ${missing.length} id(s): ${ids}. Updates to them will be lost.`);
    }
    if (hookPending.size > 0) {
      for (const el of hookPending) {
        if (el.__bid !== undefined && nodes.get(el.__bid) !== el) continue;
        if (mountHook(el)) hookDirty.delete(el);
      }
    }
    if (hookDirty.size > 0) {
      for (const el of hookDirty) {
        const rec = activeHooks.get(el);
        if (rec?.mounted && !rec.dead) rec.hook?.updated?.(el, rec.ctx);
      }
    }
    if (onCmd) {
      for (let i = 0; i < cmds.length; i++) onCmd(cmds[i][0], cmds[i][1], cmds[i][2]);
    }
    return count;
  }

  return { apply, nodes, slotOf, detach, activeHooks };
}

// Runs one WASM call plus its patch at a time per instance. A patch reads its frame straight from WASM memory,
// and patching can synchronously fire events (blur, focus) or notify islands that share the instance; those wait
// here in order, so nothing overwrites or detaches the frame while it is being read. Tasks learn whether they waited.
function laneFor(ex) {
  let lane = lanes.get(ex);
  if (!lane) {
    const queue = [];
    let busy = false;
    lane = (task) => {
      if (busy) { queue.push(task); return; }
      busy = true;
      try {
        task(false);
      } finally {
        while (queue.length > 0) {
          try { queue.shift()(true); } catch (err) {
            if (typeof reportError === "function") reportError(err); else console.error(err);
          }
        }
        busy = false;
      }
    };
    lanes.set(ex, lane);
  }
  return lane;
}

const moduleCache = new Map();

async function loadModule(srcOrBytes) {
  if (typeof srcOrBytes !== "string") {
    return srcOrBytes instanceof WebAssembly.Module ? srcOrBytes : WebAssembly.compile(srcOrBytes);
  }
  if (!moduleCache.has(srcOrBytes)) {
    const p = (async () => {
      const res = await fetch(srcOrBytes);
      if (WebAssembly.compileStreaming) {
        try { return await WebAssembly.compileStreaming(res.clone()); } catch {}
      }
      return WebAssembly.compile(await res.arrayBuffer());
    })();
    p.catch(() => {
      if (moduleCache.get(srcOrBytes) === p) moduleCache.delete(srcOrBytes);
    });
    moduleCache.set(srcOrBytes, p);
  }
  return moduleCache.get(srcOrBytes);
}

async function acquireInstance(srcOrBytes) {
  if (typeof srcOrBytes !== "string") {
    const mod = await loadModule(srcOrBytes);
    const imports = WebAssembly.Module.imports(mod);
    if (imports.length !== 0) throw new Error(`blood-dom: expected 0 imports, got ${imports.length}`);
    const inst = await WebAssembly.instantiate(mod, {});
    const ex = inst.exports;
    if (ex.__wasm_call_ctors) ex.__wasm_call_ctors();
    return { ex, release() {} };
  }
  let entry = instanceCache.get(srcOrBytes);
  if (!entry) {
    entry = { refCount: 0, promise: null };
    entry.promise = (async () => {
      const mod = await loadModule(srcOrBytes);
      const imports = WebAssembly.Module.imports(mod);
      if (imports.length !== 0) throw new Error(`blood-dom: expected 0 imports, got ${imports.length}`);
      const inst = await WebAssembly.instantiate(mod, {});
      const ex = inst.exports;
      if (ex.__wasm_call_ctors) ex.__wasm_call_ctors();
      return { mod, inst, ex };
    })();
    entry.promise.catch(() => {
      if (entry.refCount <= 0 && instanceCache.get(srcOrBytes) === entry) instanceCache.delete(srcOrBytes);
    });
    instanceCache.set(srcOrBytes, entry);
  }
  entry.refCount++;
  const release = () => {
    entry.refCount--;
    if (entry.refCount <= 0 && instanceCache.get(srcOrBytes) === entry) instanceCache.delete(srcOrBytes);
  };
  try {
    const rec = await entry.promise;
    return { ex: rec.ex, release };
  } catch (err) {
    release();
    throw err;
  }
}

// Resolves to null, leaving `root` untouched, when `signal` aborts before the module is ready.
export async function mountWasm(srcOrBytes, root, { state = "", entry = "", resume = false, doc, initialOutCap = 4096, signal } = {}) {
  const { ex, release } = await acquireInstance(srcOrBytes);
  if (signal?.aborted) { release(); return null; }
  const run = laneFor(ex);
  const d = doc || root.ownerDocument || (typeof document !== "undefined" ? document : undefined);
  const win = d?.defaultView || (typeof window !== "undefined" ? window : undefined);

  let outCap = initialOutCap;
  let outPtr = ex.blood_alloc(outCap, 16) >>> 0;
  let inCap = 256;
  let inPtr = ex.blood_alloc(inCap, 16) >>> 0;

  function ensureIn(need) {
    if (need > inCap) {
      if (inPtr) ex.blood_free(inPtr, inCap);
      inCap = Math.max(need, inCap * 2);
      inPtr = ex.blood_alloc(inCap, 16) >>> 0;
    }
  }

  function writeIn(s, off = 0) {
    const raw = typeof s === "string" ? te.encode(s) : s;
    const end = off + raw.byteLength;
    if (end > inCap) {
      if (inPtr) ex.blood_free(inPtr, inCap);
      inCap = Math.max(end, inCap * 2);
      inPtr = ex.blood_alloc(inCap, 16) >>> 0;
    }
    if (raw.byteLength > 0) new Uint8Array(ex.memory.buffer, inPtr + off, raw.byteLength).set(raw);
    return raw.byteLength;
  }

  const entryBytes = te.encode(String(entry ?? ""));
  const stateBytes = te.encode(String(state ?? ""));
  ensureIn(Math.max(entryBytes.byteLength + stateBytes.byteLength, 1));
  if (entryBytes.byteLength > 0) new Uint8Array(ex.memory.buffer, inPtr, entryBytes.byteLength).set(entryBytes);
  if (stateBytes.byteLength > 0) {
    new Uint8Array(ex.memory.buffer, inPtr + entryBytes.byteLength, stateBytes.byteLength).set(stateBytes);
  }

  const islandLabel = root.getAttribute?.("data-bw-island") || String(entry || "island");
  let handle;
  if (typeof ex.bw_open_entry === "function") {
    handle = callWasm(ex, `${islandLabel}:bw_open_entry`, () =>
      ex.bw_open_entry(inPtr, entryBytes.byteLength, inPtr + entryBytes.byteLength, stateBytes.byteLength));
  } else {
    handle = callWasm(ex, `${islandLabel}:bw_open`, () =>
      ex.bw_open(inPtr + entryBytes.byteLength, stateBytes.byteLength));
  }

  let closed = false;
  let lastOps = 0;
  let lastBytes = 0;
  let lastRafTs = null;
  const rafIds = new Set();
  const timeoutIds = new Set();
  const fetches = new Map(); // reqId -> AbortController
  const observers = new Set();
  const cleanups = [];
  const subs = new Set();
  const gpuCanvases = new Map(); // selector -> WeakRef(canvas)

  const setT = (fn, ms) => (win && typeof win.setTimeout === "function" ? win.setTimeout(fn, ms) : setTimeout(fn, ms));
  const clrT = (id) => { if (win && typeof win.clearTimeout === "function") win.clearTimeout(id); else clearTimeout(id); };
  const nowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

  function callOut(fn, opName) {
    let need = callWasm(ex, `${islandLabel}:${opName}`, () => fn(outPtr, outCap)) >>> 0;
    if (need > outCap) {
      ex.blood_free(outPtr, outCap);
      outCap = Math.max(need, outCap * 2);
      outPtr = ex.blood_alloc(outCap, 16) >>> 0;
      need = (ex.bw_flush
        ? callWasm(ex, `${islandLabel}:bw_flush`, () => ex.bw_flush(handle, outPtr, outCap))
        : callWasm(ex, `${islandLabel}:${opName}`, () => fn(outPtr, outCap))) >>> 0;
    }
    return new Uint8Array(ex.memory.buffer, outPtr, need);
  }

  function resolveEl(sel) {
    if (!sel) return root;
    if (sel === "html" || sel === ":root") return d?.documentElement || null;
    if (sel === "body") return d?.body || null;
    try {
      const r = root.querySelector?.(sel);
      if (r) return r;
    } catch {}
    try {
      const q = d?.querySelector?.(sel);
      if (q) return q;
    } catch {}
    if (sel.startsWith("#")) return d?.getElementById?.(sel.slice(1)) || null;
    return null;
  }

  function getCaps() {
    return (win || (typeof globalThis !== "undefined" ? globalThis : undefined))?.__bw_caps;
  }

  function addWinListener(name, fn, opts) {
    if (!win?.addEventListener) return;
    win.addEventListener(name, fn, opts);
    cleanups.push(() => win.removeEventListener?.(name, fn, opts));
  }

  function addDocListener(name, fn, opts) {
    if (!d?.addEventListener) return;
    d.addEventListener(name, fn, opts);
    cleanups.push(() => d.removeEventListener?.(name, fn, opts));
  }

  function scheduleRaf(fn) {
    if (win?.requestAnimationFrame) {
      const id = win.requestAnimationFrame((ts) => {
        rafIds.delete(id);
        if (!closed) fn(ts);
      });
      rafIds.add(id);
      return;
    }
    const id = setT(() => {
      timeoutIds.delete(id);
      if (!closed) fn();
    }, 16);
    timeoutIds.add(id);
  }

  // Only call on the lane: `frame` is a live view of WASM memory.
  // `lastOps`/`lastBytes` describe the call the page made, not follow-ups its patch queued.
  function exchange(queued, payload, call, ev, opName) {
    const pLen = writeIn(payload);
    const frame = callOut((p, c) => call(pLen, p, c), opName);
    if (!queued) lastBytes = frame.byteLength;
    const ops = frame.byteLength > 0 ? host.apply(frame, ev) : 0;
    if (!queued && frame.byteLength > 0) lastOps = ops;
  }

  function notify(kind, reqId, payload) {
    if (closed || typeof ex.bw_notify !== "function") return;
    run((queued) => {
      if (closed) return;
      exchange(queued, payload ?? "", (pLen, p, c) => ex.bw_notify(handle, kind >>> 0, reqId >>> 0, inPtr, pLen, p, c), undefined, "bw_notify");
    });
  }

  // `payload` is only valid during the call; anything that outlives it must copy.
  function onCmd(kind, reqId, payload) {
    if (closed) return;
    switch (kind) {
      case 1: { // CMD_RAF
        scheduleRaf((ts) => {
          const now = typeof ts === "number" ? ts : nowMs();
          const dt = lastRafTs === null ? 0 : now - lastRafTs;
          lastRafTs = now;
          notify(HOST_RAF, reqId, `${num(now)},${num(dt)},${num(win?.devicePixelRatio || 1)},${num(win?.innerWidth)},${num(win?.innerHeight)},${num(win?.scrollY)}`);
          if (rafIds.size === 0) lastRafTs = null;
        });
        return;
      }
      case 2: { // CMD_TIMEOUT
        const ms = num(Number(td.decode(payload)));
        const id = setT(() => {
          timeoutIds.delete(id);
          if (!closed) notify(HOST_TIMEOUT, reqId, "");
        }, ms);
        timeoutIds.add(id);
        return;
      }
      case 3: { // CMD_FETCH
        const s = td.decode(payload);
        const i1 = s.indexOf("\n");
        const i2 = i1 < 0 ? -1 : s.indexOf("\n", i1 + 1);
        const method = i1 < 0 ? s : s.slice(0, i1);
        const url = i1 < 0 ? "" : (i2 < 0 ? s.slice(i1 + 1) : s.slice(i1 + 1, i2));
        const body = i2 < 0 ? "" : s.slice(i2 + 1);
        const fetchFn = win?.fetch || (typeof fetch !== "undefined" ? fetch : undefined);
        if (!fetchFn) { notify(HOST_FETCH_ERR, reqId, "fetch unavailable"); return; }
        const m = (method || "GET").toUpperCase();
        const init = { method: m };
        if (body !== "" && m !== "GET" && m !== "HEAD") init.body = body;
        Promise.resolve(fetchFn.call(win || globalThis, url, init))
          .then(async (res) => {
            const text = await res.text();
            if (!closed) notify(HOST_FETCH_OK, reqId, `${res.status}\n${text}`);
          })
          .catch((err) => {
            if (!closed) notify(HOST_FETCH_ERR, reqId, String(err?.message || err));
          });
        return;
      }
      case 4: { // CMD_PUSH_STATE
        try { win?.history?.pushState?.(null, "", td.decode(payload)); } catch {}
        return;
      }
      case 5: { // CMD_REPLACE_STATE
        try { win?.history?.replaceState?.(null, "", td.decode(payload)); } catch {}
        return;
      }
      case 6: { // CMD_STORAGE_SET
        const s = td.decode(payload);
        const i = s.indexOf("\n");
        const key = i < 0 ? s : s.slice(0, i);
        const val = i < 0 ? "" : s.slice(i + 1);
        try { win?.localStorage?.setItem(key, val); } catch {}
        return;
      }
      case 7: { // CMD_STORAGE_GET
        let v = "";
        try { v = win?.localStorage?.getItem(td.decode(payload)) ?? ""; } catch {}
        notify(HOST_STORAGE, reqId, v);
        return;
      }
      case 8: { // CMD_MEASURE
        const el = resolveEl(td.decode(payload));
        const r = el && typeof el.getBoundingClientRect === "function"
          ? el.getBoundingClientRect()
          : { left: 0, top: 0, width: 0, height: 0 };
        notify(HOST_MEASURE, reqId, `${num(r.left)},${num(r.top)},${num(r.width)},${num(r.height)},${num(win?.devicePixelRatio || 1)}`);
        return;
      }
      case 9: { // CMD_OBSERVE_RESIZE
        const sel = td.decode(payload);
        const el = resolveEl(sel) || root;
        const RO = win?.ResizeObserver || (typeof ResizeObserver !== "undefined" ? ResizeObserver : undefined);
        if (RO) {
          const ro = new RO((entries) => {
            if (closed) return;
            const en = entries[entries.length - 1];
            const r = en?.contentRect || el.getBoundingClientRect?.() || { width: 0, height: 0 };
            notify(HOST_RESIZE, reqId, `${num(r.width)},${num(r.height)},${num(win?.devicePixelRatio || 1)}`);
          });
          ro.observe(el);
          observers.add(ro);
        } else {
          const r = el.getBoundingClientRect?.() || { width: 0, height: 0 };
          notify(HOST_RESIZE, reqId, `${num(r.width)},${num(r.height)},${num(win?.devicePixelRatio || 1)}`);
        }
        return;
      }
      case 10: { // CMD_OBSERVE_VISIBLE
        const sel = td.decode(payload);
        const el = resolveEl(sel) || root;
        const IO = win?.IntersectionObserver || (typeof IntersectionObserver !== "undefined" ? IntersectionObserver : undefined);
        if (IO) {
          const io = new IO((entries) => {
            if (closed) return;
            const en = entries[entries.length - 1];
            notify(HOST_VISIBLE, reqId, `${en?.isIntersecting ? 1 : 0},${num(en?.intersectionRatio)}`);
          }, { threshold: [0, 0.25, 0.4, 0.5, 0.75, 1] });
          io.observe(el);
          observers.add(io);
        } else {
          notify(HOST_VISIBLE, reqId, "1,1");
        }
        return;
      }
      case 11: { // CMD_MATCH_MEDIA
        const q = td.decode(payload);
        const mm = win?.matchMedia;
        if (typeof mm === "function") {
          const mql = mm.call(win, q);
          notify(HOST_MEDIA, reqId, mql.matches ? "1" : "0");
          const onChange = () => { if (!closed) notify(HOST_MEDIA, reqId, mql.matches ? "1" : "0"); };
          if (mql.addEventListener) {
            mql.addEventListener("change", onChange);
            cleanups.push(() => mql.removeEventListener?.("change", onChange));
          } else if (mql.addListener) {
            mql.addListener(onChange);
            cleanups.push(() => mql.removeListener?.(onChange));
          }
        } else {
          notify(HOST_MEDIA, reqId, "0");
        }
        return;
      }
      case 12: { // CMD_CLIPBOARD_WRITE
        const text = td.decode(payload);
        try {
          const p = win?.navigator?.clipboard?.writeText?.(text);
          if (p?.catch) p.catch(() => {});
        } catch {}
        return;
      }
      case 13: { // CMD_FONTS_READY
        const ready = d?.fonts?.ready;
        if (ready?.then) {
          ready.then(() => { if (!closed) notify(HOST_FONTS_READY, reqId, "1"); }).catch(() => {});
        } else {
          notify(HOST_FONTS_READY, reqId, "1");
        }
        return;
      }
      case 14: { // CMD_SET_TITLE
        if (d) d.title = td.decode(payload);
        return;
      }
      case 15: { // CMD_SCROLL_TO
        const s = td.decode(payload);
        if (s.startsWith("y:")) {
          const y = num(Number(s.slice(2)));
          try {
            if (win?.scrollTo) {
              try { win.scrollTo({ top: y, behavior: "auto" }); }
              catch { win.scrollTo(0, y); }
            }
          } catch {}
          return;
        }
        const i = s.indexOf("\n");
        const sel = i < 0 ? s : s.slice(0, i);
        const smooth = i >= 0 && s.slice(i + 1).trim() === "1";
        const el = resolveEl(sel);
        if (typeof el?.scrollIntoView === "function") el.scrollIntoView({ behavior: smooth ? "smooth" : "auto" });
        return;
      }
      case 16: { // CMD_BROADCAST
        const msg = td.decode(payload);
        for (const isl of liveIslands) {
          try { isl.notify(HOST_CUSTOM, 0, msg); } catch {}
        }
        return;
      }
      case 17: { // CMD_CANVAS2D
        if (payload.byteLength < 2) return;
        const selLen = payload[0] | (payload[1] << 8);
        if (payload.byteLength < 2 + selLen) return;
        const sel = td.decode(payload.subarray(2, 2 + selLen));
        const data = payload.subarray(2 + selLen);
        const el = resolveEl(sel);
        const fn = getCaps()?.canvas2d;
        if (el && typeof fn === "function") fn(el, data);
        return;
      }
      case 18: { // CMD_GPU
        if (payload.byteLength < 2) return;
        const selLen = payload[0] | (payload[1] << 8);
        if (payload.byteLength < 2 + selLen) return;
        const sel = td.decode(payload.subarray(2, 2 + selLen));
        const data = payload.subarray(2 + selLen);
        const el = resolveEl(sel);
        const fn = getCaps()?.gpu;
        if (el && typeof fn === "function") {
          const known = gpuCanvases.get(sel);
          const replaced = known !== undefined && known.deref() !== el;
          if (!known || replaced) gpuCanvases.set(sel, new WeakRef(el));
          const onContextEvent = (ev) => {
            if (closed || gpuCanvases.get(sel)?.deref() !== el) return;
            let lost = true;
            if (typeof ev === "boolean") lost = ev;
            else if (ev === "0" || ev === "restored" || ev === "webglcontextrestored") lost = false;
            else if (ev === "1" || ev === "lost" || ev === "webglcontextlost") lost = true;
            else if (ev && typeof ev === "object") {
              lost = ev.lost !== undefined ? !!ev.lost : ev.type !== "restored" && ev.type !== "webglcontextrestored";
            }
            notify(HOST_GPU_CONTEXT_LOST, reqId, lost ? "1" : "0");
          };
          fn(el, data, onContextEvent);
          if (replaced) {
            // A new canvas has an empty but working WebGL2 context: lost, then immediately restored.
            onContextEvent(true);
            onContextEvent(false);
          }
        }
        return;
      }
      case 19: { // CMD_AUDIO
        const fn = getCaps()?.audio;
        if (typeof fn === "function") {
          fn(payload, (msg) => { if (!closed) notify(HOST_AUDIO_MSG, reqId, String(msg)); });
        }
        return;
      }
      case 20: { // CMD_FOCUS_SEL
        const el = resolveEl(td.decode(payload));
        if (typeof el?.focus === "function") el.focus();
        return;
      }
      case 21: { // CMD_SET_STYLE_SEL
        const s = td.decode(payload);
        const i1 = s.indexOf("\n");
        const i2 = i1 < 0 ? -1 : s.indexOf("\n", i1 + 1);
        if (i1 < 0 || i2 < 0) return;
        const el = resolveEl(s.slice(0, i1));
        const prop = s.slice(i1 + 1, i2);
        const val = s.slice(i2 + 1);
        if (val === "") {
          if (el?.style?.removeProperty) el.style.removeProperty(prop);
        } else if (el?.style?.setProperty) {
          el.style.setProperty(prop, val);
        }
        return;
      }
      case 22: { // CMD_SUBSCRIBE
        const type = td.decode(payload);
        if (subs.has(type)) return;
        subs.add(type);
        if (type === "visibility") {
          addDocListener("visibilitychange", () => {
            if (!closed) notify(HOST_VISIBILITY_CHANGE, reqId, d.visibilityState === "hidden" ? "0" : "1");
          });
        } else if (type === "popstate") {
          addWinListener("popstate", () => {
            if (closed) return;
            const l = win?.location;
            notify(HOST_POPSTATE, reqId, `${l?.pathname || ""}${l?.search || ""}${l?.hash || ""}`);
          });
        } else if (type === "resize") {
          addWinListener("resize", () => {
            if (closed) return;
            notify(HOST_WINDOW_RESIZE, reqId, `${num(win?.innerWidth)},${num(win?.innerHeight)},${num(win?.devicePixelRatio || 1)}`);
          });
        } else if (type === "keydown" || type === "keyup") {
          addWinListener(type, (ev) => {
            if (closed) return;
            notify(HOST_WINDOW_KEY, reqId, `${ev?.key || ""}\t${ev?.code || ""}\t${modBits(ev)}\t${ev?.repeat ? 1 : 0}\t${ev?.isComposing ? 1 : 0}`);
          }, type === "keyup" ? { capture: true } : undefined);
        } else if (type === "blur") {
          addWinListener("blur", () => {
            if (!closed) notify(HOST_WINDOW_BLUR, reqId, "");
          });
        } else if (type === "scroll") {
          addWinListener("scroll", () => {
            if (closed) return;
            const de = d?.documentElement || d?.body;
            notify(HOST_WINDOW_SCROLL, reqId, `${num(win?.scrollY)},${num(win?.scrollX)},${num(de?.scrollHeight)},${num(win?.innerHeight)}`);
          }, { passive: true });
        }
        return;
      }
      case 23: { // CMD_POINTER_CAPTURE_SEL
        const s = td.decode(payload);
        const i1 = s.indexOf("\n");
        const i2 = i1 < 0 ? -1 : s.indexOf("\n", i1 + 1);
        if (i1 < 0) return;
        const el = resolveEl(s.slice(0, i1));
        const pid = num(Number(i2 < 0 ? s.slice(i1 + 1) : s.slice(i1 + 1, i2)));
        const on = i2 >= 0 && s.slice(i2 + 1).trim() === "1";
        if (on) {
          if (typeof el?.setPointerCapture === "function") {
            try { el.setPointerCapture(pid); } catch {}
          }
        } else if (typeof el?.releasePointerCapture === "function") {
          try { el.releasePointerCapture(pid); } catch {}
        }
        return;
      }
      case 24: { // CMD_SET_DOC_ATTR
        const s = td.decode(payload);
        const i = s.indexOf("\n");
        const de = d?.documentElement;
        if (de) {
          if (i < 0) de.removeAttribute(s);
          else de.setAttribute(s.slice(0, i), s.slice(i + 1));
        }
        return;
      }
      case 25: { // CMD_LOAD_STYLE
        const s = td.decode(payload);
        const i = s.indexOf("\n");
        if (i < 0) {
          const old = d?.getElementById?.(s);
          if (old) old.remove();
          return;
        }
        const id = s.slice(0, i);
        const href = s.slice(i + 1);
        if (!d) return;
        const existing = d.getElementById?.(id);
        if (existing) {
          if (existing.getAttribute("href") !== href) existing.setAttribute("href", href);
          return;
        }
        const link = d.createElement("link");
        link.setAttribute("rel", "stylesheet");
        link.setAttribute("id", id);
        link.setAttribute("href", href);
        (d.head || d.documentElement)?.appendChild(link);
        return;
      }
      case 26: { // CMD_BOOT_ISLAND
        const s = td.decode(payload);
        const i = s.indexOf("\n");
        const name = i < 0 ? s : s.slice(0, i);
        const msg = i < 0 ? "" : s.slice(i + 1);
        const el = d?.querySelector?.(`[data-bw-island="${name.replace(/"/g, '\\"')}"]`);
        if (!el) return;
        const booter = docBooters.get(d);
        const p = booter
          ? booter(el)
          : mountWasm(el.getAttribute("data-bw-src"), el, {
              state: el.getAttribute("data-bw-state") || "",
              entry: el.getAttribute("data-bw-entry") || el.getAttribute("data-bw-island") || "",
              resume: el.getAttribute("data-bw-mode") !== "mount",
              doc: d,
            });
        Promise.resolve(p)
          .then((app) => {
            if (app && msg) { try { app.notify(HOST_CUSTOM, 0, msg); } catch {} }
          })
          .catch(() => {});
        return;
      }
      case 27: { // CMD_BROADCAST_STICKY
        const msg = td.decode(payload);
        const i = msg.indexOf("\n");
        const topic = i < 0 ? msg : msg.slice(0, i);
        const key = d || globalThis;
        let map = docSticky.get(key);
        if (!map) { map = new Map(); docSticky.set(key, map); }
        map.set(topic, msg);
        for (const isl of liveIslands) {
          try { isl.notify(HOST_CUSTOM, 0, msg); } catch {}
        }
        return;
      }
      case 28: { // CMD_FETCH_EX
        const s = td.decode(payload);
        const end = s.indexOf("\n\n");
        const head = end < 0 ? s : s.slice(0, end);
        const body = end < 0 ? "" : s.slice(end + 2);
        const [method, url, ...lines] = head.split("\n");
        const fetchFn = win?.fetch || (typeof fetch !== "undefined" ? fetch : undefined);
        if (!fetchFn) { notify(HOST_FETCH_ERR, reqId, "fetch unavailable"); return; }
        const m = (method || "GET").toUpperCase();
        const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
        if (ctl) fetches.set(reqId, ctl);
        const done = (k, text) => {
          if (ctl && fetches.get(reqId) === ctl) fetches.delete(reqId);
          if (!closed && !(ctl && ctl.signal.aborted)) notify(k, reqId, text);
        };
        (async () => {
          const headers = new Headers();
          for (const l of lines) {
            const i = l.indexOf(": ");
            if (i > 0) headers.append(l.slice(0, i), l.slice(i + 2));
          }
          const init = { method: m, headers };
          if (ctl) init.signal = ctl.signal;
          if (body !== "" && m !== "GET" && m !== "HEAD") init.body = body;
          const res = await fetchFn.call(win || globalThis, url, init);
          return `${res.status}\n${await res.text()}`;
        })().then((t) => done(HOST_FETCH_OK, t), (e) => done(HOST_FETCH_ERR, String(e?.message || e)));
        return;
      }
      case 29: { // CMD_FETCH_ABORT
        const ctl = fetches.get(reqId);
        if (ctl) { fetches.delete(reqId); try { ctl.abort(); } catch {} }
        return;
      }
      case 30: { // CMD_PORT
        const s = td.decode(payload);
        const i = s.indexOf("\n");
        const targetId = i < 0 ? s : s.slice(0, i);
        const data = i < 0 ? "" : s.slice(i + 1);
        const el = d?.getElementById?.(targetId) || resolveEl(targetId);
        if (el) {
          const rec = host.activeHooks.get(el);
          if (rec?.mounted && !rec.dead) rec.hook?.onPort?.(el, data, rec.ctx);
          if (typeof CustomEvent === "function") {
            el.dispatchEvent?.(new CustomEvent("bw-port", { detail: data }));
          }
        }
        return;
      }
      default:
        return;
    }
  }

  let host;
  host = createHost(root, (_slot, kind, payload, ev, el) => {
    if (closed) return;
    run((queued) => {
      // A queued event's slot may since belong to another binding, so look it up again.
      const slot = closed ? undefined : host.slotOf(el, kind);
      if (slot !== undefined) exchange(queued, payload, (pLen, p, c) => ex.bw_event(handle, slot, inPtr, pLen, p, c), ev, "bw_event");
    });
  }, d, onCmd, notify);

  const live = { notify };
  liveIslands.add(live);

  const sticky = docSticky.get(d || globalThis);
  const priorSticky = sticky && sticky.size > 0 ? [...sticky.values()] : null;
  run((queued) => exchange(queued, "", (_pLen, p, c) => (resume ? ex.bw_resume(handle, p, c) : ex.bw_mount(handle, p, c)), undefined, resume ? "bw_resume" : "bw_mount"));
  if (priorSticky && !closed) {
    for (const msg of priorSticky) {
      try { notify(HOST_CUSTOM, 0, msg); } catch {}
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    liveIslands.delete(live);
    for (const id of rafIds) {
      try { if (win?.cancelAnimationFrame) win.cancelAnimationFrame(id); else clearTimeout(id); } catch {}
    }
    rafIds.clear();
    for (const id of timeoutIds) {
      try { clrT(id); } catch {}
    }
    timeoutIds.clear();
    for (const ctl of fetches.values()) { try { ctl.abort(); } catch {} }
    fetches.clear();
    for (const ob of observers) {
      try { ob.disconnect?.(); } catch {}
    }
    observers.clear();
    for (const fn of cleanups) {
      try { fn(); } catch {}
    }
    cleanups.length = 0;
    host.detach();
    run(() => {
      try { if (typeof ex.bw_close === "function") ex.bw_close(handle); } catch {}
      try { if (outPtr) ex.blood_free(outPtr, outCap); } catch {}
      try { if (inPtr) ex.blood_free(inPtr, inCap); } catch {}
    });
    release();
  }

  return {
    host,
    notify,
    get lastOps() { return lastOps; },
    get lastBytes() { return lastBytes; },
    close,
  };
}

// Live server-driven mode: receives base64-encoded BWOP frames over SSE, POSTs events back.
export function connectLive(streamUrl, eventUrl, root, { doc } = {}) {
  const host = createHost(root, (_slot, kind, value, _ev, el) => {
    // Wait out a patch in progress, then look the slot up: the patch may have rebound or removed `el`.
    queueMicrotask(() => {
      const slot = host.slotOf(el, kind);
      if (slot === undefined) return;
      fetch(eventUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slot, kind, value }),
      }).catch(() => {});
    });
  }, doc);
  const es = new EventSource(streamUrl);
  let seq = 0;
  es.addEventListener("bw-op", (e) => {
    const frame = decodeBase64(e.data);
    const id = Number(e.lastEventId) || 0;
    // Skip patches replayed after a reconnect. A full remount (CLEAR_ROOT first) or a new session (id 1) starts over.
    if (id > 1 && id <= seq && frame[16] !== 12) return;
    seq = id;
    host.apply(frame);
  });
  es.addEventListener("bw-resync", () => {
    fetch(`${eventUrl}?resync=1`, { method: "POST" }).catch(() => {});
  });
  return { host, close: () => es.close() };
}

// ── Tier 1 declarative ClientOps (0 KB WASM) ─────────────────────────────────

export function selectTab(doc, group, id) {
  const tabs = doc.querySelectorAll(`[data-bw-tab^="${group}:"]`);
  for (const t of tabs) {
    const on = t.getAttribute("data-bw-tab") === `${group}:${id}`;
    t.setAttribute("aria-selected", on ? "true" : "false");
    t.setAttribute("tabindex", on ? "0" : "-1");
    if (on) t.setAttribute("data-active", "true"); else t.removeAttribute("data-active");
  }
  const panels = doc.querySelectorAll(`[data-bw-panel^="${group}:"]`);
  for (const p of panels) {
    const on = p.getAttribute("data-bw-panel") === `${group}:${id}`;
    if (on) p.removeAttribute("hidden"); else p.setAttribute("hidden", "");
  }
}

export function guessPlatform(ua = "") {
  const s = ua.toLowerCase();
  if (s.includes("win")) return "windows";
  if (s.includes("linux") || s.includes("x11")) return "linux";
  return "mac";
}

function flashCopied(el) {
  const label = el.getAttribute("data-bw-copied");
  if (el.__bwTimer) clearTimeout(el.__bwTimer);
  if (label && el.__bwOrig === undefined) el.__bwOrig = el.textContent;
  el.setAttribute("data-copied", "true");
  if (label) el.textContent = label;
  el.__bwTimer = setTimeout(() => {
    el.removeAttribute("data-copied");
    if (label && el.__bwOrig !== undefined) el.textContent = el.__bwOrig;
  }, 1600);
}

export function initClientOps(doc = document, win = window) {
  // Auto-select visitor platform tab when requested.
  const ua = win.navigator?.userAgentData?.platform || win.navigator?.userAgent || "";
  for (const el of doc.querySelectorAll("[data-bw-platform]")) {
    const group = el.getAttribute("data-bw-platform");
    const plat = guessPlatform(ua);
    if (doc.querySelector(`[data-bw-tab="${group}:${plat}"]`)) selectTab(doc, group, plat);
  }

  doc.addEventListener("click", (ev) => {
    const t = ev.target?.closest?.("[data-bw-copy],[data-bw-tab],[data-bw-toggle-class],[data-bw-toggle-hidden],[data-bw-theme],[data-bw-dialog-open],[data-bw-dialog-close],[data-bw-share],[data-bw-scroll]");
    if (!t) return;

    if (t.hasAttribute("data-bw-copy")) {
      const text = t.getAttribute("data-bw-copy") || "";
      const p = win.navigator?.clipboard?.writeText?.(text);
      if (p?.then) p.then(() => flashCopied(t)).catch(() => {});
      else flashCopied(t);
    }
    if (t.hasAttribute("data-bw-tab")) {
      const [g, id] = (t.getAttribute("data-bw-tab") || "").split(":");
      if (g && id) selectTab(doc, g, id);
    }
    if (t.hasAttribute("data-bw-toggle-class")) {
      const [sel, cls] = (t.getAttribute("data-bw-toggle-class") || "").split("|");
      if (sel && cls) for (const n of doc.querySelectorAll(sel)) n.classList.toggle(cls);
    }
    if (t.hasAttribute("data-bw-toggle-hidden")) {
      const sel = t.getAttribute("data-bw-toggle-hidden");
      if (sel) for (const n of doc.querySelectorAll(sel)) {
        if (n.hasAttribute("hidden")) n.removeAttribute("hidden"); else n.setAttribute("hidden", "");
      }
    }
    if (t.hasAttribute("data-bw-theme")) {
      const root = doc.documentElement;
      const cur = root.getAttribute("data-theme") || "dark";
      const next = cur === "dark" ? "light" : "dark";
      root.setAttribute("data-theme", next);
      try { win.localStorage?.setItem("bw-theme", next); } catch {}
    }
    if (t.hasAttribute("data-bw-dialog-open")) {
      const d = doc.getElementById(t.getAttribute("data-bw-dialog-open"));
      if (d && !d.open && d.showModal) d.showModal();
    }
    if (t.hasAttribute("data-bw-dialog-close")) {
      const d = doc.getElementById(t.getAttribute("data-bw-dialog-close"));
      if (d && d.open && d.close) d.close();
    }
    if (t.hasAttribute("data-bw-share")) {
      const url = win.location?.href || "";
      const title = t.getAttribute("data-bw-share") || doc.title || "";
      if (win.navigator?.share) win.navigator.share({ title, url }).catch(() => {});
      else win.navigator?.clipboard?.writeText?.(url)?.then?.(() => flashCopied(t));
    }
    if (t.hasAttribute("data-bw-scroll")) {
      doc.querySelector(t.getAttribute("data-bw-scroll"))?.scrollIntoView?.({ behavior: "smooth" });
    }
  });

  // Keyboard arrow navigation for accessible tablists.
  doc.addEventListener("keydown", (ev) => {
    if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
    const t = ev.target?.closest?.("[data-bw-tab]");
    if (!t) return;
    const [g] = (t.getAttribute("data-bw-tab") || "").split(":");
    const tabs = [...doc.querySelectorAll(`[data-bw-tab^="${g}:"]`)];
    const i = tabs.indexOf(t);
    if (i < 0) return;
    const next = tabs[(i + (ev.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
    const [, id] = next.getAttribute("data-bw-tab").split(":");
    selectTab(doc, g, id);
    next.focus?.();
    ev.preventDefault?.();
  });
}

// ── Tier 2 lazy WASM island hydration + early-event replay ───────────────────

// Boots every island in `doc` on its trigger, keeps up with islands added or removed later, and returns a dispose function.
export function initIslands(doc = document, win = window) {
  const islands = new Map(); // el -> { ctl, app, booted, clicks, onClick }
  const mounted = new WeakSet();

  const track = (el) => {
    let island = islands.get(el);
    if (!island) {
      island = { ctl: new AbortController(), app: null, booted: null, clicks: [], onClick: null };
      islands.set(el, island);
    }
    return island;
  };

  const boot = (el) => {
    const src = el.getAttribute("data-bw-src");
    if (!src) return Promise.resolve(null);
    const island = track(el);
    if (island.booted) return island.booted;
    const { signal } = island.ctl;
    const state = el.getAttribute("data-bw-state") || "";
    const entry = el.getAttribute("data-bw-entry") || el.getAttribute("data-bw-island") || "";
    // Server markup can be adopted once; an island put back after removal renders afresh.
    const resume = el.getAttribute("data-bw-mode") !== "mount" && !mounted.has(el) && !el.hasAttribute("data-bw-hydrated");
    island.booted = mountWasm(src, el, { state, entry, resume, doc, signal }).then((app) => {
      if (!app) return null;
      mounted.add(el);
      if (signal.aborted) { app.close(); return null; }
      island.app = app;
      el.setAttribute("data-bw-hydrated", "true");
      return app;
    }).finally(() => replayClicks(el, island));
    return island.booted;
  };

  // Queues every non-link click on `el` until it has booted.
  const holdClicks = (el) => {
    const island = track(el);
    if (island.onClick) return;
    island.onClick = (ev) => {
      if (isPlainLink(el, ev.target)) return;
      ev.preventDefault();
      ev.stopPropagation();
      island.clicks.push([ev.target, ev]);
      boot(el);
    };
    el.addEventListener("click", island.onClick, true);
  };

  const replayClicks = (el, island) => {
    if (island.onClick) {
      el.removeEventListener("click", island.onClick, true);
      island.onClick = null;
    }
    if (island.ctl.signal.aborted) return;
    for (const [target, ev] of island.clicks.splice(0)) {
      target.dispatchEvent(new win.MouseEvent("click", ev || { bubbles: true, cancelable: true, composed: true }));
    }
  };

  const wire = (el) => {
    if (islands.has(el) || !el.getAttribute("data-bw-src")) return;
    const { signal } = track(el).ctl;
    const on = el.getAttribute("data-bw-on") || "visible";
    if (on === "manual") {
      // Deferred until the host requests boot via CMD_BOOT_ISLAND.
      return;
    }
    if (!el.hasAttribute("data-bw-hydrated")) holdClicks(el);
    if (on === "load") {
      boot(el);
    } else if (on === "idle") {
      if (win.requestIdleCallback) {
        const id = win.requestIdleCallback(() => boot(el), { timeout: 1500 });
        signal.addEventListener("abort", () => win.cancelIdleCallback(id));
      } else {
        const id = setTimeout(() => boot(el), 200);
        signal.addEventListener("abort", () => clearTimeout(id));
      }
    } else if (on === "visible" && typeof win.IntersectionObserver !== "undefined") {
      const io = new win.IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) { io.disconnect(); boot(el); }
      }, { rootMargin: "200px" });
      io.observe(el);
      signal.addEventListener("abort", () => io.disconnect());
    } else if (on === "interact") {
      const prefetch = () => { const s = el.getAttribute("data-bw-src"); if (s) loadModule(s).catch(() => {}); };
      el.addEventListener("pointerenter", prefetch, { once: true, signal });
    } else {
      boot(el);
    }
  };

  const drop = (el) => {
    const island = islands.get(el);
    islands.delete(el);
    island.ctl.abort();
    if (island.onClick) el.removeEventListener("click", island.onClick, true);
    island.app?.close();
    el.removeAttribute("data-bw-hydrated");
  };

  docBooters.set(doc, boot);
  for (const el of doc.querySelectorAll("[data-bw-island]")) wire(el);

  let mo = null;
  if (typeof win.MutationObserver !== "undefined") {
    mo = new win.MutationObserver((records) => {
      let hasRemoved = false;
      for (let i = 0; i < records.length; i++) {
        if (records[i].removedNodes.length > 0) { hasRemoved = true; break; }
      }
      if (hasRemoved) {
        for (const el of islands.keys()) if (!el.isConnected) drop(el);
      }
      for (const rec of records) {
        for (const n of rec.addedNodes) {
          if (n.nodeType !== 1) continue;
          if (n.__bid !== undefined && !sawNestedIsland) continue;
          if (!n.isConnected) continue;
          if (n.hasAttribute("data-bw-island")) wire(n);
          for (const el of n.querySelectorAll("[data-bw-island]")) wire(el);
        }
      }
    });
    mo.observe(doc.documentElement || doc.body, { childList: true, subtree: true });
  }

  // Replay any clicks captured before blood-dom.js finished loading, ahead of clicks made while the island boots.
  if (earlyClickOff && typeof document !== "undefined" && doc === document) {
    earlyClickOff();
    earlyClickOff = null;
  }
  win.__bw_ready = true;
  const q = win.__bw_q || [];
  win.__bw_q = [];
  for (const [el, target] of q) {
    if (!islands.has(el)) continue;
    holdClicks(el);
    islands.get(el).clicks.push([target]);
    boot(el);
  }

  return () => {
    mo?.disconnect();
    for (const el of islands.keys()) drop(el);
    if (docBooters.get(doc) === boot) docBooters.delete(doc);
  };
}

// Swaps streamed `<template data-bw-fill>` chunks into their holes without inline scripts, so it works under a strict CSP.
function fillHoles(doc, win) {
  const sweep = () => {
    let swapped;
    do {
      swapped = false;
      for (const t of doc.querySelectorAll("template[data-bw-fill]")) {
        // The parser may still be filling a template that has nothing after it yet.
        if (doc.readyState === "loading" && !t.nextSibling) continue;
        const id = t.getAttribute("data-bw-fill");
        const hole = [...doc.querySelectorAll("[data-bw-hole]")].find((h) => h.getAttribute("data-bw-hole") === id);
        if (hole) { hole.replaceWith(t.content); t.remove(); swapped = true; }
      }
    } while (swapped);
    if (doc.readyState !== "loading" && !doc.querySelector("[data-bw-hole]")) mo?.disconnect();
  };
  const mo = typeof win.MutationObserver !== "undefined" ? new win.MutationObserver(sweep) : null;
  mo?.observe(doc.documentElement, { childList: true, subtree: true });
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", sweep, { once: true });
  sweep();
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  window.__bw_swap ||= function (id) {
    var h = document.querySelector('[data-bw-hole="' + id + '"]');
    var t = document.querySelector('template[data-bw-fill="' + id + '"]');
    if (h && t) { h.replaceWith(t.content); t.remove(); }
  };
  try {
    const de = document.documentElement;
    if (de && de.hasAttribute("data-bw-theme-init")) {
      const t = window.localStorage?.getItem("bw-theme");
      if (t) {
        if (typeof de.setAttribute === "function") de.setAttribute("data-theme", t);
        else de.dataset.theme = t;
      }
    }
  } catch {}
  if (document.readyState === "loading" && !window.__bw_ready && !window.__bw_q) {
    window.__bw_q = [];
    const onEarly = (ev) => {
      if (window.__bw_ready) return;
      const el = ev.target?.closest?.('[data-bw-island]:not([data-bw-on="manual"]):not([data-bw-hydrated])');
      if (!el || isPlainLink(el, ev.target)) return;
      ev.preventDefault();
      ev.stopPropagation();
      window.__bw_q.push([el, ev.target]);
    };
    document.addEventListener("click", onEarly, true);
    earlyClickOff = () => document.removeEventListener("click", onEarly, true);
  }
  fillHoles(document, window);
  const start = () => { initClientOps(document, window); initIslands(document, window); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
}
