import { BoxGeometry, CylinderGeometry, Matrix4, Quaternion, SphereGeometry, Vector3 } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// NOTE Each burst sphere at its largest radius. No spheres: a sphere of radius 0, so a merge still works.
const createBurstGeometry = ({ spheres }) =>
  spheres.length === 0
    ? new SphereGeometry(0, 8, 4)
    : mergeGeometries(
        spheres.map(({ center, radius, endRadius }) =>
          new SphereGeometry(Math.max(radius, endRadius), 24, 16).translate(
            center.x,
            center.y,
            center.z,
          ),
        ),
      );

// NOTE Geometry of a collider shape in shape space. colliderMatrix moves it to world space.
export const createColliderGeometry = (shape) =>
  shape.type === 'burst'
    ? createBurstGeometry(shape.burst)
    : shape.type === 'box'
      ? new BoxGeometry(shape.size.x, shape.size.y, shape.size.z)
      : shape.type === 'cylinder'
        ? new CylinderGeometry(shape.radius, shape.radius, shape.height, 48)
        : new SphereGeometry(shape.type === 'sphere' ? shape.radius : 1, 48, 32);

// NOTE Shape space to world space, as the solver sees the shape
export const colliderMatrix = (shape) =>
  new Matrix4().compose(
    shape.position,
    // NOTE inverseRotation is world to shape space. Its transpose is the shape rotation.
    new Quaternion().setFromRotationMatrix(
      new Matrix4().setFromMatrix3(shape.inverseRotation.clone().transpose()),
    ),
    shape.type === 'ellipsoid' ? shape.radius : new Vector3(1, 1, 1),
  );
