import {
  Cartesian3,
  Math as CesiumMath,
  Matrix4,
  PerspectiveFrustum,
  Transforms,
  type Camera as CesiumCamera,
} from 'cesium';
import { Matrix4 as ThreeMatrix4, Vector3, type PerspectiveCamera } from 'three';
import type { LonLat } from '../../../shared/types/coords';
import type { CameraPose } from '../../../shared/types/state';
import {
  cartesianToEcef,
  enuVectorToThree,
  lonLatToCartesian,
} from '../coords/ecef-enu';

/**
 * Cesium 相机 ↔ Three 相机同步器。
 * 以 ENU 切平面为桥梁，把 Cesium 的 ECEF 姿态映射到 Three 场景。
 */
export class CameraSync {
  private origin!: Cartesian3;
  private enuToEcefFrame!: Matrix4;
  private ecefToEnuFrame!: Matrix4;
  private readonly eye = new Vector3();
  private readonly direction = new Vector3();
  private readonly up = new Vector3();
  private readonly target = new Vector3();
  private readonly lookMatrix = new ThreeMatrix4();
  private lastPose: CameraPose | null = null;

  constructor(origin: LonLat) {
    this.setOrigin(origin);
  }

  /** 切换 ENU 切平面原点（多地点共用同一渲染运行时，切换场景时调用） */
  setOrigin(origin: LonLat): void {
    this.origin = lonLatToCartesian(origin);
    this.enuToEcefFrame = Transforms.eastNorthUpToFixedFrame(this.origin);
    this.ecefToEnuFrame = Matrix4.inverse(this.enuToEcefFrame, new Matrix4());
  }

  get pose(): CameraPose | null {
    return this.lastPose;
  }

  /** 把 Cesium 相机姿态同步到 Three 透视相机 */
  syncFromCesium(cesiumCamera: CesiumCamera, threeCamera: PerspectiveCamera): void {
    // 位置：ECEF → ENU → Three
    const enuPosition = Matrix4.multiplyByPoint(
      this.ecefToEnuFrame,
      cesiumCamera.positionWC,
      new Cartesian3(),
    );
    enuVectorToThree(enuPosition.x, enuPosition.y, enuPosition.z, this.eye);

    // 方向与上向量：ECEF 向量 → ENU → Three
    const enuDirection = Matrix4.multiplyByPointAsVector(
      this.ecefToEnuFrame,
      cesiumCamera.directionWC,
      new Cartesian3(),
    );
    enuVectorToThree(enuDirection.x, enuDirection.y, enuDirection.z, this.direction).normalize();
    const enuUp = Matrix4.multiplyByPointAsVector(
      this.ecefToEnuFrame,
      cesiumCamera.upWC,
      new Cartesian3(),
    );
    enuVectorToThree(enuUp.x, enuUp.y, enuUp.z, this.up).normalize();

    threeCamera.position.copy(this.eye);
    threeCamera.up.copy(this.up);
    this.target.copy(this.eye).add(this.direction);
    this.lookMatrix.lookAt(this.eye, this.target, this.up);
    threeCamera.quaternion.setFromRotationMatrix(this.lookMatrix);
    threeCamera.updateMatrixWorld(true);

    // 对齐视场角：Cesium 的 fov 在宽屏下是水平角，Three 的 fov 是垂直角
    const frustum = cesiumCamera.frustum;
    if (frustum instanceof PerspectiveFrustum) {
      const aspect = threeCamera.aspect;
      const fov = frustum.fov ?? CesiumMath.toRadians(60);
      const verticalFov =
        aspect > 1 ? 2 * Math.atan(Math.tan(fov / 2) / aspect) : fov;
      const fovDeg = CesiumMath.toDegrees(verticalFov);
      if (Math.abs(threeCamera.fov - fovDeg) > 0.01) {
        threeCamera.fov = fovDeg;
        threeCamera.updateProjectionMatrix();
      }
    }

    // 记录共享姿态（供调试 / 其它域使用）
    this.lastPose = {
      position: cartesianToEcef(cesiumCamera.positionWC),
      heading: CesiumMath.toDegrees(cesiumCamera.heading),
      pitch: CesiumMath.toDegrees(cesiumCamera.pitch),
      roll: CesiumMath.toDegrees(cesiumCamera.roll),
    };
  }
}
