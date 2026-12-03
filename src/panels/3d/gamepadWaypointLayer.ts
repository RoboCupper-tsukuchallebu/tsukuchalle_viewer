// ゲームパッドで登録した waypoint の 3D の部分。各点に印と番号（1 始まり）を置き、順に線でつなぐ。
import {
  BufferGeometry, CanvasTexture, Group, Line, LineBasicMaterial, Points, PointsMaterial, Sprite, SpriteMaterial, type Object3D, type Scene,
} from "three";
import { extractPathPoints } from "./pathLayer.ts";

export const gamepadWaypointLabel = "ゲームパッドの waypoint";

/** 走行経路（黄）・軌跡（水色）・走行経路の waypoint の印（紫）・走行デバッグの各色と見分けられる色。 */
const waypointColor = 0x99ff33;
const markerSizePixels = 12;
/** 番号の高さ（画面の高さに対する割合）。sizeAttenuation を切るので、遠くても読める。 */
const numberHeightRatio = 0.05;
/** 番号を印の上に浮かせる高さ（m）。 */
const numberLiftMeters = 0.3;
const numberCanvasSizePixels = 64;
const numberFont = "bold 44px sans-serif";

function createNumberSprite(number: number): Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = numberCanvasSizePixels;
  canvas.height = numberCanvasSizePixels;
  const context = canvas.getContext("2d");
  if (context) {
    context.font = numberFont;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.lineWidth = 6;
    context.strokeStyle = "#000000";
    context.strokeText(String(number), numberCanvasSizePixels / 2, numberCanvasSizePixels / 2);
    context.fillStyle = `#${waypointColor.toString(16)}`;
    context.fillText(String(number), numberCanvasSizePixels / 2, numberCanvasSizePixels / 2);
  }
  const sprite = new Sprite(new SpriteMaterial({ map: new CanvasTexture(canvas), transparent: true, depthWrite: false, sizeAttenuation: false }));
  sprite.name = String(number);
  sprite.scale.set(numberHeightRatio, numberHeightRatio, 1);
  return sprite;
}

function disposeChild(child: Object3D): void {
  if (child instanceof Sprite) {
    child.material.map?.dispose();
    child.material.dispose();
  } else if (child instanceof Line || child instanceof Points) {
    (child as Line | Points).geometry.dispose();
    ((child as Line | Points).material as LineBasicMaterial | PointsMaterial).dispose();
  }
}

export function createGamepadWaypointLayer(scene: Scene) {
  /** Path の frame に置き、表示フレームへ TF で動かす（走行経路と同じ）。 */
  const object = new Group();
  object.visible = false;
  scene.add(object);
  let frame: string | undefined;

  function clear(): void {
    object.children.forEach(disposeChild);
    object.clear();
    object.visible = false;
    frame = undefined;
  }
  return {
    object,
    /** 空の Path なら何も出さない。表示中の点は毎回全部作り直す（登録・取り消しのたびに全点が届くため）。 */
    get frame(): string | undefined {
      return frame;
    },
    /** 読めれば true。読めないときは表示を変えない。 */
    update(value: unknown): boolean {
      const extracted = extractPathPoints(value);
      if (!extracted) return false;
      clear();
      if (extracted.points.length === 0) return true;
      frame = extracted.frame;
      object.add(
        new Line(new BufferGeometry().setFromPoints(extracted.points), new LineBasicMaterial({ color: waypointColor })),
        new Points(
          new BufferGeometry().setFromPoints(extracted.points),
          new PointsMaterial({ color: waypointColor, size: markerSizePixels, sizeAttenuation: false }),
        ),
      );
      extracted.points.forEach((point, index) => {
        const sprite = createNumberSprite(index + 1);
        sprite.position.set(point.x, point.y, point.z + numberLiftMeters);
        object.add(sprite);
      });
      return true;
    },
    clear,
    dispose(): void {
      clear();
      scene.remove(object);
    },
  };
}

export type GamepadWaypointLayer = ReturnType<typeof createGamepadWaypointLayer>;
