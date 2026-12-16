import { useEffect, useRef, useState } from 'react';
import { Modal } from './ui/index.js';

/**
 * Camera QR scanner used on the connect screen to read the server address QR
 * shown in the desktop sidebar. Stops the camera stream as soon as a code is
 * decoded or the modal closes.
 *
 * @param {{ open: boolean, onClose: () => void, onDetected: (value: string) => void }} props
 */
export default function QrScannerModal({ open, onClose, onDetected }) {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const onDetectedRef = useRef(onDetected);
  const [error, setError] = useState(null);

  useEffect(() => {
    onDetectedRef.current = onDetected;
  }, [onDetected]);

  useEffect(() => {
    if (!open) return undefined;
    setError(null);
    let cancelled = false;
    let stream = null;
    let timer = null;
    let decodeQr = null;

    const stop = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (stream) {
        for (const track of stream.getTracks()) track.stop();
        stream = null;
      }
      const video = videoRef.current;
      if (video) video.srcObject = null;
    };

    const scanFrame = () => {
      if (cancelled) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (video && canvas && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        const width = video.videoWidth;
        const height = video.videoHeight;
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx && decodeQr) {
          ctx.drawImage(video, 0, 0, width, height);
          const image = ctx.getImageData(0, 0, width, height);
          const result = decodeQr(image.data, width, height, { inversionAttempts: 'attemptBoth' });
          if (result?.data) {
            stop();
            onDetectedRef.current?.(result.data);
            return;
          }
        }
      }
      timer = setTimeout(scanFrame, 200);
    };

    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('Camera access is not available on this device.');
        return;
      }
      try {
        const module = await import('jsqr');
        decodeQr = module.default;
        if (cancelled) return;
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (cancelled) { stop(); return; }
        const video = videoRef.current;
        if (!video) { stop(); return; }
        video.srcObject = stream;
        await video.play();
        if (!cancelled) scanFrame();
      } catch (err) {
        if (cancelled) return;
        stop();
        const messages = {
          NotAllowedError: 'Camera permission was denied. Allow camera access and try again.',
          NotFoundError: 'No camera was found on this device.',
        };
        setError(messages[err?.name] ?? 'Could not start the camera.');
      }
    };

    start();
    return () => {
      cancelled = true;
      stop();
    };
  }, [open]);

  return (
    <Modal open={open} onClose={onClose} title="Scan server QR code">
      <div className="qr-scanner">
        {error ? (
          <p className="connect-error">{error}</p>
        ) : (
          <video ref={videoRef} className="qr-video" playsInline muted />
        )}
        <canvas ref={canvasRef} style={{ display: 'none' }} />
        <p className="text-mut" style={{ fontSize: 'var(--fs-sm)', textAlign: 'center' }}>
          Open Photo Quest on your desktop and scan the QR code shown under the
          server address in the sidebar.
        </p>
      </div>
    </Modal>
  );
}
