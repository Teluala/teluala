/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
import {
  type Mat4,
  type Vec3,
  mul4,
  perspectiveZ01,
  lookAt,
  v3,
  ecef,
  geodeticNormal,
  eastNorthUpAxes,
  WGS84_A,
  WGS84_E2,
  D2R,
} from './math3d.js';
export type CameraState = {
  lon: number;
  lat: number;
  range: number;
  heading: number;
  pitch: number;
  roll: number;
};
export const FOV = 45 * (Math.PI / 180);
export type NearPolicy = {
  nearScale?: number;
  nearMin?: number;
  /**
   * Optional close-range regime: below `closeRange` the near plane uses
   * `closeNearScale` instead of `nearScale`; between `closeRange` and
   * `farRange` the scale interpolates linearly in log(range). Lets a
   * street-level pose keep a metre-scale near plane without moving the
   * near plane closer at city scale (which costs depth resolution for the
   * whole scene and shows as translucent-pass flicker).
   */
  closeNearScale?: number;
  closeRange?: number;
  farRange?: number;
};
/** The near-plane policy every camera starts from: near = max(range * 0.25, 7.5e-6 ≈ 48 m); 7.5e-6 = 0.25 × the 3e-5 range floor. */
export const DEFAULT_NEAR_POLICY = { nearScale: 0.25, nearMin: 7.5e-6 } as const;
/** near = max(range * scale(range), nearMin) (defaults DEFAULT_NEAR_POLICY); far reaches past the horizon. */
export function nearFar(
  range: number,
  policy?: NearPolicy,
): {
  near: number;
  far: number;
} {
  const nearScale = policy?.nearScale ?? DEFAULT_NEAR_POLICY.nearScale,
    nearMin = policy?.nearMin ?? DEFAULT_NEAR_POLICY.nearMin;
  let scale = nearScale;
  const closeNearScale = policy?.closeNearScale;
  if (closeNearScale !== undefined) {
    const closeRange = policy?.closeRange ?? 0,
      farRange = Math.max(policy?.farRange ?? closeRange * 10, closeRange);
    if (range <= closeRange) scale = closeNearScale;
    else if (range < farRange) {
      const t =
        (Math.log(range) - Math.log(closeRange)) / (Math.log(farRange) - Math.log(closeRange));
      scale = closeNearScale + (nearScale - closeNearScale) * t;
    }
  }
  const altC = Math.max(1e-5, range);
  const horizon = Math.sqrt(2 * WGS84_A * altC + altC * altC);
  return { near: Math.max(range * scale, nearMin), far: range + horizon + 0.08 * WGS84_A };
}
function viewBasis(c: CameraState, targetAlt = 0) {
  const t = ecef(c.lon, c.lat, targetAlt);
  const { east, north, up } = eastNorthUpAxes(c.lon, c.lat);
  const chd = Math.cos(c.heading),
    shd = Math.sin(c.heading);
  const cp = Math.cos(c.pitch),
    sp = Math.sin(c.pitch);
  const dir: Vec3 = [
    cp * (chd * north[0] + shd * east[0]) + sp * up[0],
    cp * (chd * north[1] + shd * east[1]) + sp * up[1],
    cp * (chd * north[2] + shd * east[2]) + sp * up[2],
  ];
  return { t, up, east, north, chd, shd, dir };
}
export function cameraEye(c: CameraState, targetAlt = 0): Vec3 {
  const { t, dir } = viewBasis(c, targetAlt);
  return [t[0] - dir[0] * c.range, t[1] - dir[1] * c.range, t[2] - dir[2] * c.range];
}
/** Eye, look-at target and the (near-vertical / roll adjusted) up hint shared by the view matrix and the NDC rays. */
function viewFrame(c: CameraState, targetAlt = 0): { eye: Vec3; t: Vec3; up: Vec3 } {
  const { t, up, east, north, chd, shd, dir } = viewBasis(c, targetAlt);
  const eye: Vec3 = [t[0] - dir[0] * c.range, t[1] - dir[1] * c.range, t[2] - dir[2] * c.range];
  const upHint: Vec3 =
    c.pitch < -Math.PI / 2 + 0.05
      ? [
          chd * north[0] + shd * east[0],
          chd * north[1] + shd * east[1],
          chd * north[2] + shd * east[2],
        ]
      : up;
  let finalUp = upHint;
  if (c.roll) {
    const k = v3.norm(dir),
      cr = Math.cos(c.roll),
      sr = Math.sin(c.roll);
    const kv = v3.cross(k, upHint);
    const kd = k[0] * upHint[0] + k[1] * upHint[1] + k[2] * upHint[2];
    finalUp = [
      upHint[0] * cr + kv[0] * sr + k[0] * kd * (1 - cr),
      upHint[1] * cr + kv[1] * sr + k[1] * kd * (1 - cr),
      upHint[2] * cr + kv[2] * sr + k[2] * kd * (1 - cr),
    ];
  }
  return { eye, t, up: finalUp };
}
export function cameraViewProj(
  c: CameraState,
  aspect: number,
  targetAlt = 0,
  near?: NearPolicy,
): Mat4 {
  const { eye, t, up } = viewFrame(c, targetAlt);
  const nf = nearFar(c.range, near);
  return mul4(perspectiveZ01(FOV, aspect, nf.near, nf.far), lookAt(eye, t, up));
}
/**
 * World-space ray through a normalized device coordinate (nx, ny in [-1, 1], +y up).
 * Built from the camera basis instead of unprojecting through an inverse
 * view-projection: the projection only scales the right/up axes by tan(fov/2)
 * (times aspect on x), so no 4x4 inverse is needed and the far/near dynamic
 * range never enters the arithmetic.
 */
export type CameraRayCaster = (nx: number, ny: number) => { origin: Vec3; dir: Vec3 };
/** Precomputes the camera basis once so many rays (e.g. a view-bounds grid) share the trigonometry. */
export function cameraRayCaster(c: CameraState, aspect: number, targetAlt = 0): CameraRayCaster {
  const { eye, t, up } = viewFrame(c, targetAlt);
  const back = v3.norm(v3.sub(eye, t));
  const right = v3.norm(v3.cross(up, back));
  const camUp = v3.cross(back, right);
  const k = Math.tan(FOV / 2),
    ka = k * aspect;
  return (nx, ny) => {
    const kx = nx * ka,
      ky = ny * k;
    return {
      origin: eye,
      dir: v3.norm([
        kx * right[0] + ky * camUp[0] - back[0],
        kx * right[1] + ky * camUp[1] - back[1],
        kx * right[2] + ky * camUp[2] - back[2],
      ]),
    };
  };
}
export function cameraRay(
  c: CameraState,
  aspect: number,
  nx: number,
  ny: number,
  targetAlt = 0,
): {
  origin: Vec3;
  dir: Vec3;
} {
  return cameraRayCaster(c, aspect, targetAlt)(nx, ny);
}
export function regionScreenPixels(
  vp: Mat4,
  widthPx: number,
  heightPx: number,
  dpr: number,
  west: number,
  south: number,
  east: number,
  north: number,
): number | null {
  const lonlat: Array<[number, number]> = [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
  ];
  const clip: Array<[number, number, number]> = lonlat.map(([lon, lat]) => {
    const p = ecef(lon, lat, 0);
    return [
      vp[0] * p[0] + vp[4] * p[1] + vp[8] * p[2] + vp[12],
      vp[1] * p[0] + vp[5] * p[1] + vp[9] * p[2] + vp[13],
      vp[3] * p[0] + vp[7] * p[1] + vp[11] * p[2] + vp[15],
    ];
  });
  const EPS = 1e-6;
  const poly: Array<[number, number, number]> = [];
  for (let i = 0; i < clip.length; i++) {
    const a = clip[i],
      b = clip[(i + 1) % clip.length];
    const aIn = a[2] > EPS,
      bIn = b[2] > EPS;
    if (aIn) poly.push(a);
    if (aIn !== bIn) {
      const t = (EPS - a[2]) / (b[2] - a[2]);
      poly.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, EPS]);
    }
  }
  if (poly.length < 3) return null;
  const sx: number[] = [],
    sy: number[] = [];
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const [cx, cy, cw] of poly) {
    const x = ((cx / cw) * 0.5 + 0.5) * widthPx;
    const y = (0.5 - (cy / cw) * 0.5) * heightPx;
    sx.push(x);
    sy.push(y);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (maxX < 0 || minX > widthPx || maxY < 0 || minY > heightPx) return null;
  let area2 = 0;
  for (let i = 0; i < sx.length; i++) {
    const j = (i + 1) % sx.length;
    area2 += sx[i] * sy[j] - sx[j] * sy[i];
  }
  return Math.sqrt(Math.abs(area2) / 2) / dpr;
}
/** Geodetic coordinates (degrees, world-unit altitude) of a world-space point; inverse of `ecef`. */
export function geodetic(p: Vec3): { lon: number; lat: number; alt: number } {
  const x = p[0],
    y = p[1],
    z = p[2];
  const r = Math.hypot(x, y);
  const lon = Math.atan2(y, x);
  let lat = Math.atan2(z, r * (1 - WGS84_E2));
  let N = WGS84_A;
  for (let i = 0; i < 6; i++) {
    const s = Math.sin(lat);
    N = WGS84_A / Math.sqrt(1 - WGS84_E2 * s * s);
    lat = Math.atan2(z + WGS84_E2 * N * s, r);
  }
  const s = Math.sin(lat),
    c = Math.cos(lat);
  const alt = c > 1e-9 ? r / c - N : Math.abs(z) / Math.abs(s) - N * (1 - WGS84_E2);
  return { lon: lon / D2R, lat: lat / D2R, alt };
}
export type SettledLookAt = {
  lon: number;
  lat: number;
  range: number;
  heading: number;
  pitch: number;
  /** Ground height (world units) under the new look-at point. */
  targetAlt: number;
};
/**
 * Slides the look-at point along the line of sight onto the ground without
 * moving the eye, so the picture stays still. Used after interactive
 * navigation stops, when the ground under the look-at point is not at
 * `targetAlt`.
 *
 * `heightAt` returns the ground height in world units. Returns null when the
 * line of sight is too shallow to meet the ground near the camera, the solve
 * does not converge, or the new range/pitch would leave `limits`; the caller
 * then falls back to moving the eye.
 */
export function settleLookAt(
  c: CameraState,
  targetAlt: number,
  heightAt: (lonDeg: number, latDeg: number) => number,
  limits: { rangeMin: number; rangeMax: number; pitchMin: number; pitchMax: number },
  tolerance = 1e-9,
): SettledLookAt | null {
  const { t, dir } = viewBasis(c, targetAlt);
  const eye: Vec3 = [t[0] - dir[0] * c.range, t[1] - dir[1] * c.range, t[2] - dir[2] * c.range];
  type Probe = { r: number; f: number; g: { lon: number; lat: number; alt: number }; h: number };
  const probe = (r: number): Probe => {
    const p: Vec3 = [eye[0] + dir[0] * r, eye[1] + dir[1] * r, eye[2] + dir[2] * r];
    const g = geodetic(p);
    const h = heightAt(g.lon, g.lat);
    return { r, f: g.alt - h, g, h };
  };
  const slopeAt = (g: { lon: number; lat: number }): number => {
    const up = geodeticNormal(g.lon, g.lat);
    return dir[0] * up[0] + dir[1] * up[1] + dir[2] * up[2];
  };
  let prev = probe(c.range);
  if (slopeAt(prev.g) > -0.05) return null;
  let cur = probe(prev.r - prev.f / slopeAt(prev.g));
  const br: { above: Probe | null; below: Probe | null } = { above: null, below: null };
  const note = (q: Probe) => {
    if (q.f > 0) br.above = q;
    else br.below = q;
  };
  note(prev);
  note(cur);
  let sameSide = 0;
  for (let i = 0; i < 32; i++) {
    if (Math.abs(cur.f) <= tolerance) return finish(cur);
    if (!(cur.r > 0)) return null;
    let next: number;
    const { above, below } = br;
    if (above && below) {
      const lo = Math.min(above.r, below.r),
        hi = Math.max(above.r, below.r);
      next = above.r - (above.f * (below.r - above.r)) / (below.f - above.f);
      if (sameSide >= 2 || !(next > lo && next < hi)) next = (lo + hi) / 2;
    } else {
      const df = cur.f - prev.f;
      let step = df !== 0 ? (-cur.f * (cur.r - prev.r)) / df : -cur.f / slopeAt(cur.g);
      const maxStep = 2 * Math.abs(cur.r - prev.r) || Math.abs(cur.f);
      step = Math.max(-maxStep, Math.min(maxStep, step));
      next = cur.r + step;
    }
    const q = probe(next);
    sameSide = Math.sign(q.f) === Math.sign(cur.f) ? sameSide + 1 : 0;
    prev = cur;
    cur = q;
    note(cur);
  }
  return null;
  function finish(q: Probe): SettledLookAt | null {
    const range = q.r;
    if (range < limits.rangeMin || range > limits.rangeMax) return null;
    const up = geodeticNormal(q.g.lon, q.g.lat);
    const east = v3.norm(v3.cross([0, 0, 1], up));
    const north = v3.cross(up, east);
    const sp = dir[0] * up[0] + dir[1] * up[1] + dir[2] * up[2];
    const pitch = Math.asin(Math.max(-1, Math.min(1, sp)));
    if (pitch < limits.pitchMin || pitch > limits.pitchMax) return null;
    const hx = dir[0] * east[0] + dir[1] * east[1] + dir[2] * east[2];
    const hy = dir[0] * north[0] + dir[1] * north[1] + dir[2] * north[2];
    let heading = Math.atan2(hx, hy);
    heading += Math.round((c.heading - heading) / (2 * Math.PI)) * 2 * Math.PI;
    return { lon: q.g.lon, lat: q.g.lat, range, heading, pitch, targetAlt: q.h };
  }
}
