// Perspective fit for an upright three-quarter view. Project the box corners
// onto the camera axes. Each corner needs room for both its depth and its
// distance from the optical axis, in both portrait and landscape windows.
export function modelFrame(size, aspect, verticalFov) {
  const azimuth = 36 * Math.PI / 180;
  const elevation = 27 * Math.PI / 180;
  const sinA = Math.sin(azimuth), cosA = Math.cos(azimuth);
  const sinE = Math.sin(elevation), cosE = Math.cos(elevation);
  const halfHeight = Math.tan(verticalFov * Math.PI / 360) * 0.84;
  const halfWidth = halfHeight * aspect;
  let distance = 0;
  for (const x of [-size.x / 2, size.x / 2]) {
    for (const y of [-size.y / 2, size.y / 2]) {
      for (const z of [-size.z / 2, size.z / 2]) {
        const horizontal = x * cosA - z * sinA;
        const forward = x * sinA + z * cosA;
        const vertical = y * cosE - forward * sinE;
        const depth = y * sinE + forward * cosE;
        distance = Math.max(distance, depth + Math.abs(horizontal) / halfWidth,
          depth + Math.abs(vertical) / halfHeight);
      }
    }
  }
  return { distance: distance || 1, direction: [sinA * cosE, sinE, cosA * cosE] };
}
