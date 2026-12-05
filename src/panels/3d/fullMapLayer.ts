// 「地図ファイルを全部表示」の点群と走行軌跡の線（Issue #53）。どちらも map frame で、トピックの保存地図とは別の層。
// 押したときだけ作り、消すときは GPU のバッファと配列を捨てる（3,500,000 点で約 84 MB）。
import { BufferAttribute, BufferGeometry, Line, LineBasicMaterial, type Object3D, type Scene } from "three";
import { frameNames, pointSizeMeters } from "../../config.ts";
import type { ExtractedPointCloud } from "../../decoding/pointCloud.ts";
import { CloudLayer } from "./cloudLayer.ts";

/** 軌跡の線の色。高さの色（青〜緑〜赤）・走行経路（黄）・ゲームパッドの waypoint と重ならない白。 */
const trajectoryColor = 0xffffff;

export type FullMapEntry = { key: string; label: string; frame: string; object: Object3D };

export function createFullMapLayers(scene: Scene) {
  let cloud: CloudLayer | undefined;
  let trajectory: Line<BufferGeometry, LineBasicMaterial> | undefined;
  let sizeMeters: number = pointSizeMeters.default;
  const clearMap = () => {
    if (!cloud) return;
    scene.remove(cloud.object);
    cloud.dispose();
    cloud = undefined;
  };
  const clearTrajectory = () => {
    if (!trajectory) return;
    scene.remove(trajectory);
    trajectory.geometry.dispose();
    trajectory.material.dispose();
    trajectory = undefined;
  };
  return {
    showMap(result: ExtractedPointCloud): void {
      clearMap();
      cloud = new CloudLayer(result.count);
      cloud.setPointSize(sizeMeters);
      cloud.update(result, frameNames.map);
      scene.add(cloud.object);
    },
    clearMap,
    /** positions は x, y, z の順の map 座標。 */
    showTrajectory(positions: Float32Array): void {
      clearTrajectory();
      const geometry = new BufferGeometry();
      geometry.setAttribute("position", new BufferAttribute(positions, 3));
      trajectory = new Line(geometry, new LineBasicMaterial({ color: trajectoryColor }));
      // 表示フレームの変換で動くため、カリングを使わない（点群と同じ）。
      trajectory.frustumCulled = false;
      scene.add(trajectory);
    },
    clearTrajectory,
    setPointSize(nextSizeMeters: number): void {
      sizeMeters = nextSizeMeters;
      cloud?.setPointSize(nextSizeMeters);
    },
    /** 今あるものだけ。refreshScene が表示フレームへの TF を当てる。 */
    entries(): FullMapEntry[] {
      return [
        ...(cloud ? [{ key: "fullMap", label: "地図ファイル", frame: cloud.frame, object: cloud.object }] : []),
        ...(trajectory ? [{ key: "fullTrajectory", label: "走行軌跡", frame: frameNames.map, object: trajectory }] : []),
      ];
    },
    dispose(): void {
      clearMap();
      clearTrajectory();
    },
  };
}

export type FullMapLayers = ReturnType<typeof createFullMapLayers>;
