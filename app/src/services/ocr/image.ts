/**
 * 报告图片本机预处理：
 *   - EXIF 方向修正（createImageBitmap + canvas 重编码）
 *   - 最长边 > 3000 时用 pica 高质量缩放
 *   - 导出 JPEG，超 3.5MB 先降质、再按比例缩小尺寸
 * canvas 重编码天然去掉 EXIF，避免隐私泄露。
 */

export interface PreparedImage {
  dataUrl: string;
  width: number;
  height: number;
  bytes: number;
  originalType: string;
  convertedHeic: boolean;
}

/** 上传给 OCR 的 JPEG 大小上限 */
export const MAX_BYTES = 3.5 * 1024 * 1024;
/** 最长边超过该值先做一次 pica 缩放 */
export const MAX_DIMENSION = 3000;
const INITIAL_QUALITY = 0.9;

/** 导出质量的降档序列（纯函数，便于单测） */
export const QUALITY_STEPS = [0.85, 0.8, 0.75, 0.7, 0.6, 0.5] as const;

/** 超限时尺寸缩放比例（纯函数，便于单测） */
export const SCALE_STEP = 0.85;

/**
 * 当前导出字节数超限时，计算下一步导出的 JPEG quality。
 * 已用尽质量档则返回 null（调用方应转入缩小尺寸）。
 */
export function nextQuality(current: number): number | null {
  for (const q of QUALITY_STEPS) {
    if (q < current) return q;
  }
  return null;
}

/**
 * 质量降档后仍超限时，计算下一轮的缩放系数。
 * scale 相对原始位图累计：第一轮 0.85，之后每轮再 ×0.85。
 * 尺寸缩到最小边 < 480 时返回 null（再缩会严重影响识别率）。
 */
export function nextScale(currentScale: number, width: number, height: number): number | null {
  const next = currentScale * SCALE_STEP;
  const nextW = Math.round(width * next);
  const nextH = Math.round(height * next);
  if (Math.min(nextW, nextH) < 480) return null;
  return next;
}

function isHeic(file: File): boolean {
  const type = file.type.toLowerCase();
  if (type === 'image/heic' || type === 'image/heif') return true;
  return /\.(heic|heif)$/i.test(file.name);
}

export async function prepareReportImage(file: File): Promise<PreparedImage> {
  const heic = isHeic(file);
  const type = file.type.toLowerCase();
  const supported =
    heic || type === 'image/jpeg' || type === 'image/png' || type === 'image/webp' || type === '';
  if (!supported) {
    throw new Error(`不支持的图片格式（${file.type || '未知'}），请使用 JPEG / PNG / WebP 图片`);
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (e) {
    if (heic) {
      throw new Error('此浏览器无法解码 HEIC 图片，请先在相册中转换为 JPEG 后重试');
    }
    throw e instanceof Error ? e : new Error('图片解码失败，请换一张图片重试');
  }

  const srcW = bitmap.width;
  const srcH = bitmap.height;

  // 1. 最长边超限先用 pica 高质量缩放（动态加载，避免首屏体积）
  let canvas: HTMLCanvasElement;
  const longest = Math.max(srcW, srcH);
  if (longest > MAX_DIMENSION) {
    const ratio = MAX_DIMENSION / longest;
    canvas = document.createElement('canvas');
    canvas.width = Math.round(srcW * ratio);
    canvas.height = Math.round(srcH * ratio);
    const { default: createPica } = await import('pica');
    const pica = createPica({ features: ['js', 'wasm', 'ww'] });
    canvas = await pica.resize(bitmap, canvas);
  } else {
    canvas = document.createElement('canvas');
    canvas.width = srcW;
    canvas.height = srcH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('当前浏览器不支持 Canvas，无法处理图片');
    ctx.drawImage(bitmap, 0, 0);
  }
  bitmap.close();

  // 2. 导出 JPEG：先降质，仍超限再按比例缩小尺寸
  const baseW = canvas.width;
  const baseH = canvas.height;
  let scale = 1;
  let quality: number | null = INITIAL_QUALITY;

  for (;;) {
    const blob = await exportJpeg(canvas, quality);
    if (blob.size <= MAX_BYTES) {
      const dataUrl = await blobToDataURL(blob);
      return {
        dataUrl,
        width: canvas.width,
        height: canvas.height,
        bytes: blob.size,
        originalType: file.type,
        convertedHeic: heic,
      };
    }

    const q = nextQuality(quality);
    if (q !== null) {
      quality = q;
      continue;
    }

    // 质量用尽，缩小尺寸重试（质量回到 0.9）
    const s = nextScale(scale, baseW, baseH);
    if (s === null) {
      throw new Error('图片压缩后仍超过 3.5MB，请裁剪后重试');
    }
    scale = s;
    canvas = downscale(canvas, Math.round(baseW * scale), Math.round(baseH * scale));
    quality = INITIAL_QUALITY;
  }
}

function downscale(source: HTMLCanvasElement, w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('当前浏览器不支持 Canvas，无法处理图片');
  ctx.drawImage(source, 0, 0, w, h);
  return c;
}

function exportJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('图片导出失败'))),
      'image/jpeg',
      quality,
    );
  });
}

function blobToDataURL(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(blob);
  });
}
