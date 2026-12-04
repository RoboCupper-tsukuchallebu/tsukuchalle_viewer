import {
  AxesHelper,
  BoxGeometry,
  Color,
  GridHelper,
  Group,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Scene,
  WebGLRenderer,
} from "three";
import { createViewCameras, withPointSizesInPixels } from "./topDownView.ts";

export function createScene(canvasHost: HTMLElement) {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ antialias: true });
  } catch (error) {
    return { ok: false as const, reason: `3D を描けません: ${String(error)}` };
  }
  canvasHost.append(renderer.domElement);
  const scene = new Scene();
  scene.background = new Color(0x17212a);
  const camera = new PerspectiveCamera(50, 1, 0.05, 10000);
  camera.up.set(0, 0, 1);
  camera.position.set(12, -12, 12);
  const cameras = createViewCameras(camera, renderer.domElement);
  cameras.perspectiveControls.update();
  const grid = new GridHelper(100, 100);
  grid.rotation.x = Math.PI / 2;
  scene.add(grid);
  const robot = new Group();
  const robotGeometry = new BoxGeometry(0.8, 0.5, 0.3);
  const robotMaterial = new MeshBasicMaterial({ color: 0xffaa33, wireframe: true });
  const axes = new AxesHelper(1);
  robot.add(axes, new Mesh(robotGeometry, robotMaterial));
  scene.add(robot);
  const overlayGroup = new Group();
  scene.add(overlayGroup);
  function startRendering(): () => void {
    let animation = 0;
    const draw = () => {
      const width = canvasHost.clientWidth || 1;
      const height = canvasHost.clientHeight || 1;
      renderer.setSize(width, height, false);
      cameras.update(width, height);
      // 画素の比は既定の 1 のまま（setPixelRatio は使っていない）なので、canvas の高さがそのまま描くピクセル数。
      const pixelsPerMeter = cameras.pixelsPerMeter(height);
      if (pixelsPerMeter === undefined) renderer.render(scene, camera);
      else withPointSizesInPixels(scene, pixelsPerMeter, () => { renderer.render(scene, cameras.activeCamera()); });
      animation = requestAnimationFrame(draw);
    };
    draw();
    return () => {
      cancelAnimationFrame(animation);
    };
  }
  function dispose(): void {
    cameras.dispose();
    renderer.dispose();
    robotGeometry.dispose();
    robotMaterial.dispose();
    axes.dispose();
    grid.dispose();
  }
  return {
    ok: true as const,
    scene,
    camera,
    renderer,
    /** 初期位置のモードや点のドラッグが、カメラを止めるのに使う。 */
    controls: cameras.pointerControls,
    /** 今描いているカメラ（3D なら透視、上から見る表示なら正射影）。クリックの光線はこれで作る。 */
    activeCamera: () => cameras.activeCamera(),
    setTopDown: (isActive: boolean) => { cameras.setTopDown(isActive); },
    robot,
    overlayGroup,
    startRendering,
    dispose,
  };
}
