import { MOUSE, OrthographicCamera, PointsMaterial, TOUCH, Vector3, type Object3D, type PerspectiveCamera } from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

/** 上から見る表示（正射影、Issue #48）の既定。 */
export const topDownSettings = {
  /** カメラを置く高さ（見ている点からの高さ、m）。地図の高い点も手前に入るよう高くする。 */
  cameraHeightMeters: 1000,
  nearMeters: 0.1,
  farMeters: 5000,
  /** 切り替えたときの画面の縦の半分の幅（m）の下限と上限。透視のカメラの距離から決める。 */
  minimumHalfHeightMeters: 5,
  maximumHalfHeightMeters: 500,
  /** 正射影では点の大きさがピクセルになるので、m から直す。小さすぎて消えないよう、この大きさ（px）より小さくしない。 */
  minimumPointPixels: 1.5,
  /** 拡大・縮小の範囲（切り替えたときの縮尺に対する倍率）。 */
  minimumZoom: 0.02,
  maximumZoom: 100,
} as const;

/**
 * 真下を見ると、up（+z）と視線が平行になり向きが決まらない。真上からごくわずかに -y 側へずらして置き、画面の上を +y にする。
 * OrbitControls は極角を 0 にできない（EPS に丸める）ので、その分のずれも同じ向きになる。
 */
const northOffsetMeters = 1e-3;

export function orthographicBounds(halfHeight: number, aspect: number) {
  return { left: -halfHeight * aspect, right: halfHeight * aspect, top: halfHeight, bottom: -halfHeight };
}

/** 画面で 1 m が何ピクセルか。 */
export function pixelsPerMeter(canvasHeightPixels: number, zoom: number, halfHeight: number): number {
  return canvasHeightPixels * zoom / (2 * halfHeight);
}

/**
 * 正射影では PointsMaterial の sizeAttenuation が効かず、size がピクセルになる。描く間だけ、m の大きさをピクセルに直し、
 * 描いたあとで元に戻す（点の大きさの欄が持つ m の値を壊さない）。
 */
export function withPointSizesInPixels(root: Object3D, pixelsPerMeterValue: number, draw: () => void): void {
  const originalSizes = new Map<PointsMaterial, number>();
  root.traverse((object) => {
    const material = (object as { material?: unknown }).material;
    if (material instanceof PointsMaterial && material.sizeAttenuation && !originalSizes.has(material)) {
      originalSizes.set(material, material.size);
      material.size = Math.max(topDownSettings.minimumPointPixels, material.size * pixelsPerMeterValue);
    }
  });
  try {
    draw();
  } finally {
    originalSizes.forEach((size, material) => { material.size = size; });
  }
}

/** 上から見る表示（正射影）の左ドラッグと 1 本指は、平行移動。 */
const panGestures = { left: MOUSE.PAN, one: TOUCH.PAN } as const;

/**
 * 3D（透視）の操作の割り当て。
 * - 普通: 左ドラッグ・1 本指で回転、右ドラッグで平行移動（OrbitControls の既定）。
 * - 左ドラッグと 1 本指を別の用途（初期位置を置く・点を動かす）に譲る間: 左と 1 本指を外し、右ドラッグを回転にする。
 *   OrbitControls は、回転に割り当てたドラッグで Shift・Ctrl・Meta を押していると平行移動にするので、Shift+右ドラッグが平行移動になる。
 *   ホイール（と中ボタン）の拡大縮小、2 本指の拡大と移動は、どちらでも使える。
 */
const perspectiveGestures = {
  normal: { left: MOUSE.ROTATE, right: MOUSE.PAN, one: TOUCH.ROTATE },
  primaryYielded: { left: null, right: MOUSE.ROTATE, one: null },
} as const;

/**
 * 3D（透視）と上から見る表示（正射影）の 2 つのカメラと操作。
 * pointerControls.enabled は、初期位置のモードや点のドラッグが「左ドラッグと 1 本指をカメラから外す」ための窓口。
 * 外している間も、視点は動かせる。上から見る表示は、ホイールで拡大縮小、右ドラッグで平行移動、2 本指で拡大と移動。
 * 3D は、ホイールで拡大縮小、右ドラッグで回転、Shift+右ドラッグで平行移動、2 本指で拡大と移動。
 */
export function createViewCameras(perspective: PerspectiveCamera, domElement: HTMLElement) {
  const perspectiveControls = new OrbitControls(perspective, domElement);
  const orthographic = new OrthographicCamera(-1, 1, 1, -1, topDownSettings.nearMeters, topDownSettings.farMeters);
  orthographic.up.set(0, 0, 1);
  const orthographicControls = new OrbitControls(orthographic, domElement);
  orthographicControls.enableRotate = false;
  orthographicControls.minPolarAngle = 0;
  orthographicControls.maxPolarAngle = 0;
  orthographicControls.screenSpacePanning = true;
  orthographicControls.minZoom = topDownSettings.minimumZoom;
  orthographicControls.maxZoom = topDownSettings.maximumZoom;
  orthographicControls.mouseButtons = { LEFT: panGestures.left, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN };
  orthographicControls.touches = { ONE: panGestures.one, TWO: TOUCH.DOLLY_PAN };
  orthographicControls.enabled = false;
  let isTopDown = false;
  let isPointerEnabled = true;
  let halfHeight: number = topDownSettings.minimumHalfHeightMeters;

  const applyEnabled = () => {
    const perspectiveMapping = isPointerEnabled ? perspectiveGestures.normal : perspectiveGestures.primaryYielded;
    perspectiveControls.enabled = !isTopDown;
    perspectiveControls.mouseButtons.LEFT = perspectiveMapping.left;
    perspectiveControls.mouseButtons.RIGHT = perspectiveMapping.right;
    perspectiveControls.touches.ONE = perspectiveMapping.one;
    orthographicControls.enabled = isTopDown;
    orthographicControls.mouseButtons.LEFT = isPointerEnabled ? panGestures.left : null;
    orthographicControls.touches.ONE = isPointerEnabled ? panGestures.one : null;
  };
  const enterTopDown = () => {
    const target = perspectiveControls.target.clone();
    const visibleHalfHeight = perspective.position.distanceTo(target) * Math.tan((perspective.fov * Math.PI / 180) / 2);
    halfHeight = Math.min(topDownSettings.maximumHalfHeightMeters, Math.max(topDownSettings.minimumHalfHeightMeters, visibleHalfHeight));
    orthographic.zoom = 1;
    orthographicControls.target.copy(target);
    orthographic.position.set(target.x, target.y - northOffsetMeters, target.z + topDownSettings.cameraHeightMeters);
    orthographic.updateProjectionMatrix();
    orthographicControls.update();
  };
  const leaveTopDown = () => {
    // 上から見る間に動かした分だけ、3D の視点も平行に動かす（同じ場所を見続ける）。
    const shift = new Vector3().subVectors(orthographicControls.target, perspectiveControls.target).setZ(0);
    perspectiveControls.target.add(shift);
    perspective.position.add(shift);
    perspectiveControls.update();
  };
  const pointerControls = {
    get enabled() {
      return isPointerEnabled;
    },
    set enabled(value: boolean) {
      isPointerEnabled = value;
      applyEnabled();
    },
  };
  applyEnabled();
  return {
    perspectiveControls,
    orthographicControls,
    pointerControls,
    get isTopDown() {
      return isTopDown;
    },
    activeCamera(): PerspectiveCamera | OrthographicCamera {
      return isTopDown ? orthographic : perspective;
    },
    setTopDown(isActive: boolean): void {
      if (isTopDown === isActive) return;
      if (isActive) enterTopDown();
      else leaveTopDown();
      isTopDown = isActive;
      applyEnabled();
    },
    /** 描く前に毎回呼ぶ。画面の大きさに合わせ、使っている方の操作を進める。 */
    update(width: number, height: number): void {
      const aspect = width / height;
      perspective.aspect = aspect;
      perspective.updateProjectionMatrix();
      Object.assign(orthographic, orthographicBounds(halfHeight, aspect));
      orthographic.updateProjectionMatrix();
      (isTopDown ? orthographicControls : perspectiveControls).update();
    },
    /** 上から見る間の、画面で 1 m が何ピクセルか。透視なら undefined。 */
    pixelsPerMeter(canvasHeightPixels: number): number | undefined {
      return isTopDown ? pixelsPerMeter(canvasHeightPixels, orthographic.zoom, halfHeight) : undefined;
    },
    dispose(): void {
      perspectiveControls.dispose();
      orthographicControls.dispose();
    },
  };
}

export type ViewCameras = ReturnType<typeof createViewCameras>;
