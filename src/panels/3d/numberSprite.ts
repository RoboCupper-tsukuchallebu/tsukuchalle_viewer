// 3D の点の上に出す番号（画面に向いた板）。ゲームパッドの waypoint と Waypoints パネルの点が、色を変えて共有する。
import { CanvasTexture, Sprite, SpriteMaterial } from "three";

/** 番号の高さ（画面の高さに対する割合）。sizeAttenuation を切るので、遠くても読める。 */
const numberHeightRatio = 0.05;
const numberCanvasSizePixels = 64;
const numberFont = "bold 44px sans-serif";
const outlineWidthPixels = 6;

export function createNumberSprite(number: number, color: number): Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = numberCanvasSizePixels;
  canvas.height = numberCanvasSizePixels;
  const context = canvas.getContext("2d");
  if (context) {
    context.font = numberFont;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.lineWidth = outlineWidthPixels;
    context.strokeStyle = "#000000";
    context.strokeText(String(number), numberCanvasSizePixels / 2, numberCanvasSizePixels / 2);
    context.fillStyle = `#${color.toString(16).padStart(6, "0")}`;
    context.fillText(String(number), numberCanvasSizePixels / 2, numberCanvasSizePixels / 2);
  }
  const sprite = new Sprite(new SpriteMaterial({ map: new CanvasTexture(canvas), transparent: true, depthWrite: false, sizeAttenuation: false }));
  sprite.name = String(number);
  sprite.scale.set(numberHeightRatio, numberHeightRatio, 1);
  return sprite;
}

export function disposeNumberSprite(sprite: Sprite): void {
  sprite.material.map?.dispose();
  sprite.material.dispose();
}
