/* FILE PURPOSE: Draws saved GPS activities as transparent ExerFit route PNGs.
 * This module only renders the export image. It does not record GPS or edit history.
 */

export const ROUTE_PNG_WIDTH = 1080;
export const ROUTE_PNG_HEIGHT = 1920;

/** Convert milliseconds into a readable duration for the export overlay. */
function formatElapsed(milliseconds) {
  const duration = Number(milliseconds);
  const totalSeconds = Number.isFinite(duration)
    ? Math.max(0, Math.floor(duration / 1000))
    : 0;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  return `${seconds}s`;
}

/** Load a local image asset and reject cleanly when the path is unavailable. */
function loadImage(source) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () =>
      reject(new Error(`Could not load the ExerFit logo: ${source}`));
    image.src = source;
  });
}

/** Keep only valid latitude/longitude pairs from the saved GPS recording. */
function getValidPoints(activity) {
  if (!Array.isArray(activity?.points)) return [];
  return activity.points
    .filter(
      (point) =>
        Number.isFinite(Number(point?.lat)) &&
        Number.isFinite(Number(point?.lon)) &&
        Math.abs(Number(point.lat)) <= 90 &&
        Math.abs(Number(point.lon)) <= 180,
    )
    .map((point) => ({ lat: Number(point.lat), lon: Number(point.lon) }));
}

/** Center and size the route within the lower section without changing its shape. */
function projectRoute(points, area) {
  const meanLatitude =
    points.reduce((sum, point) => sum + point.lat, 0) / points.length;
  const longitudeScale = Math.max(
    0.15,
    Math.cos((meanLatitude * Math.PI) / 180),
  );
  const projected = points.map((point) => ({
    x: point.lon * longitudeScale,
    y: -point.lat,
  }));
  const minX = Math.min(...projected.map((point) => point.x));
  const maxX = Math.max(...projected.map((point) => point.x));
  const minY = Math.min(...projected.map((point) => point.y));
  const maxY = Math.max(...projected.map((point) => point.y));
  const spanX = Math.max(maxX - minX, 0.00001);
  const spanY = Math.max(maxY - minY, 0.00001);
  const scale = Math.min(area.width / spanX, area.height / spanY);
  const offsetX = area.x + (area.width - spanX * scale) / 2;
  const offsetY = area.y + (area.height - spanY * scale) / 2;
  return projected.map((point) => ({
    x: offsetX + (point.x - minX) * scale,
    y: offsetY + (point.y - minY) * scale,
  }));
}

function drawCenteredText(ctx, text, y, font, color = "#FFFFFF") {
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
  ctx.shadowBlur = 15;
  ctx.shadowOffsetY = 3;
  ctx.fillText(text, ROUTE_PNG_WIDTH / 2, y);
  ctx.restore();
}

function drawLogo(ctx, image) {
  const maxWidth = 270;
  const maxHeight = 145;
  const ratio = Math.min(
    maxWidth / image.naturalWidth,
    maxHeight / image.naturalHeight,
  );
  const width = image.naturalWidth * ratio;
  const height = image.naturalHeight * ratio;
  ctx.drawImage(image, (ROUTE_PNG_WIDTH - width) / 2, 95, width, height);
}

function drawMetric(ctx, value, label, y, size) {
  drawCenteredText(ctx, value, y, `800 ${size}px Manrope, Arial, sans-serif`);
  drawCenteredText(
    ctx,
    label.toUpperCase(),
    y + size * 0.62,
    "700 27px 'DM Sans', Arial, sans-serif",
    "rgba(255,255,255,.96)",
  );
}

function drawRoute(ctx, points, routeColor, routeArea) {
  const route = projectRoute(points, routeArea);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // A soft dark halo keeps the route legible over bright or busy photos.
  ctx.beginPath();
  route.forEach((point, index) =>
    index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y),
  );
  ctx.strokeStyle = "rgba(0,0,0,.30)";
  ctx.lineWidth = 37;
  ctx.shadowColor = "rgba(0,0,0,.45)";
  ctx.shadowBlur = 18;
  ctx.stroke();

  ctx.beginPath();
  route.forEach((point, index) =>
    index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y),
  );
  ctx.strokeStyle = "rgba(255,255,255,.92)";
  ctx.lineWidth = 25;
  ctx.shadowBlur = 0;
  ctx.stroke();

  ctx.beginPath();
  route.forEach((point, index) =>
    index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y),
  );
  ctx.strokeStyle = routeColor;
  ctx.lineWidth = 15;
  ctx.stroke();

  // Start marker: green ring with a white center.
  const first = route[0];
  ctx.beginPath();
  ctx.arc(first.x, first.y, 22, 0, Math.PI * 2);
  ctx.fillStyle = "#18C96E";
  ctx.fill();
  ctx.lineWidth = 7;
  ctx.strokeStyle = "#FFFFFF";
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(first.x, first.y, 6, 0, Math.PI * 2);
  ctx.fillStyle = "#FFFFFF";
  ctx.fill();

  // Finish marker: coral ring with a white center.
  const last = route[route.length - 1];
  ctx.beginPath();
  ctx.arc(last.x, last.y, 22, 0, Math.PI * 2);
  ctx.fillStyle = "#F05D66";
  ctx.fill();
  ctx.lineWidth = 7;
  ctx.strokeStyle = "#FFFFFF";
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(last.x, last.y, 6, 0, Math.PI * 2);
  ctx.fillStyle = "#FFFFFF";
  ctx.fill();
  ctx.restore();
}

/**
 * Render a saved activity to a transparent 1080×1920 canvas.
 * steps is displayed only when the saved activity genuinely has a numeric step count.
 */
export async function renderRoutePNG(
  activity,
  { logoSrc, routeColor = "#20D879" } = {},
) {
  const points = getValidPoints(activity);
  if (points.length < 2) {
    throw new Error(
      "This activity needs at least two valid GPS points before a route PNG can be created.",
    );
  }
  if (
    !Number.isFinite(Number(activity.distanceMeters)) ||
    Number(activity.distanceMeters) <= 0
  ) {
    throw new Error(
      "This activity does not contain a valid recorded distance.",
    );
  }
  if (!logoSrc) throw new Error("The ExerFit logo path is missing.");

  const canvas = document.createElement("canvas");
  canvas.width = ROUTE_PNG_WIDTH;
  canvas.height = ROUTE_PNG_HEIGHT;
  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) throw new Error("Your browser could not create the PNG canvas.");
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const logo = await loadImage(logoSrc);
  drawLogo(ctx, logo);

  const kilometers = Number(activity.distanceMeters) / 1000;
  const distanceText = `${kilometers.toFixed(2)} KM`;
  drawMetric(ctx, distanceText, "Distance", 365, 104);

  const savedSteps = Number(activity.steps ?? activity.stepCount);
  const hasSteps = Number.isFinite(savedSteps) && savedSteps > 0;
  let nextY = 610;
  if (hasSteps) {
    drawMetric(
      ctx,
      Math.round(savedSteps).toLocaleString(),
      "Steps",
      nextY,
      78,
    );
    nextY += 250;
  }
  drawMetric(ctx, formatElapsed(activity.durationMs), "Time", nextY, 78);

  // If no step count exists, move the route upward so the transparent overlay
  // remains balanced instead of leaving a large unused gap.
  const routeArea = hasSteps
    ? { x: 150, y: 1010, width: 780, height: 760 }
    : { x: 150, y: 800, width: 780, height: 970 };
  drawRoute(ctx, points, routeColor, routeArea);
  return canvas;
}

/** Trigger a PNG download while preserving canvas transparency. */
export function downloadRoutePNG(canvas, filename = "exerfit-route.png") {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(
          new Error("The PNG image could not be created. Please try again."),
        );
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      resolve(blob);
    }, "image/png");
  });
}
