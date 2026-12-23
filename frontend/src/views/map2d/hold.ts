// How long a pose says where the robot is, shared with the 3D view. Its render worker loads this
// file, so it imports nothing.

/**
 * Whether the pose sample of `timeNs` still says where the robot is at `playheadNs`. `continues`:
 * the next sample belongs to the same segment, so the topic was not silent between them. The 3D
 * view follows the same rule.
 */
export function isHeld(
  timeNs: number,
  playheadNs: number,
  holdNs: number,
  continues: boolean,
): boolean {
  return continues || playheadNs - timeNs <= holdNs;
}
