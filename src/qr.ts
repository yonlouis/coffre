/**
 * Lecture de QR code, entièrement sur l'appareil : caméra (getUserMedia) ou image
 * (capture d'écran choisie ou collée). Le décodeur jsQR n'est chargé qu'à la demande.
 */

type Decoder = typeof import("jsqr").default;
let decoder: Promise<Decoder> | null = null;
const jsQR = () => (decoder ??= import("jsqr").then((m) => m.default));

const canvas = document.createElement("canvas");
const ctx = () => canvas.getContext("2d", { willReadFrequently: true })!;

async function decode(src: CanvasImageSource, w: number, h: number): Promise<string | null> {
  // Les grandes captures d'écran sont réduites : plus rapide, et suffisant pour un QR code
  const scale = Math.min(1, 1600 / Math.max(w, h));
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const c = ctx();
  c.drawImage(src, 0, 0, canvas.width, canvas.height);
  const img = c.getImageData(0, 0, canvas.width, canvas.height);
  return (await jsQR())(img.data, img.width, img.height, { inversionAttempts: "attemptBoth" })?.data ?? null;
}

export async function decodeImage(file: Blob): Promise<string | null> {
  const bmp = await createImageBitmap(file);
  try { return await decode(bmp, bmp.width, bmp.height); } finally { bmp.close(); }
}

export const cameraAvailable = () => !!navigator.mediaDevices?.getUserMedia;

/** Lance la caméra dans <video> et appelle onFound au premier QR code lu. Renvoie la fonction d'arrêt. */
export async function scanCamera(video: HTMLVideoElement, onFound: (text: string) => void): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } }, audio: false,
  });
  let stopped = false;
  const stop = () => {
    stopped = true;
    for (const t of stream.getTracks()) t.stop();
    video.srcObject = null;
  };
  video.srcObject = stream;
  await video.play().catch(() => {});
  void jsQR(); // préchargement
  const tick = async () => {
    if (stopped) return;
    if (video.readyState >= 2 && video.videoWidth) {
      const text = await decode(video, video.videoWidth, video.videoHeight);
      if (text && !stopped) { stop(); onFound(text); return; }
    }
    setTimeout(() => void tick(), 200);
  };
  void tick();
  return stop;
}
