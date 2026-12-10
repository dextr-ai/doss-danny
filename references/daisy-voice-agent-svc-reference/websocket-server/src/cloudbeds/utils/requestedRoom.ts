/** "208" -> "Room 208"; a name that already says what it is stays as it is ("Room 208", "Unit 3"). */
export function roomLabel(roomName: string): string {
  const name = String(roomName).trim();
  return /^\d/.test(name) ? `Room ${name}` : name;
}
