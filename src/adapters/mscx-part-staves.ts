// The staff definitions inside a score's `<Part>`s: what kind of staff each one
// is and whether it is shown. Not to be confused with the staves of the music,
// which follow after the last `</Part>` as `<Staff id="N">`. MuseScore 4.4 and
// 4.5 number the definitions the same way (`<Staff id="3">`); 4.6 and later
// write a plain `<Staff>`.

const PART_STAFF = /<Staff(?:\s[^>]*)?>[\s\S]*?<\/Staff>/g;

/** The staff definitions of one `<Part>`, in order. */
export function partStaves(part: string): string[] {
  return part.match(PART_STAFF) ?? [];
}

/** The `<Part>` with every staff definition replaced by what `map` makes of it. */
export function mapPartStaves(part: string, map: (staff: string, index: number) => string): string {
  let index = 0;
  return part.replace(PART_STAFF, (staff) => map(staff, index++));
}

/** Puts `xml` first into a staff definition. */
export function insertIntoStaff(staff: string, xml: string): string {
  return staff.replace(/^<Staff(?:\s[^>]*)?>/, (open) => `${open}\n        ${xml}`);
}

/** The staff definition as another kind of staff; the old kind's clef goes with it. */
export function withStaffType(staff: string, staffType: string): string {
  const bare = staff.replace(/\s*<defaultClef>[^<]*<\/defaultClef>/, "");
  const old = /<StaffType\b[\s\S]*?<\/StaffType>/;
  return old.test(bare) ? bare.replace(old, staffType) : insertIntoStaff(bare, staffType);
}

/**
 * MuseScore hides the staves of an instrument along with the instrument, so
 * showing the instrument again (dropping its `<show>0</show>`) is not enough.
 */
export function showStaff(staff: string): string {
  return staff.replace(/\s*<isStaffVisible>0<\/isStaffVisible>/g, "");
}

export function hideStaff(staff: string): string {
  return insertIntoStaff(showStaff(staff), "<isStaffVisible>0</isStaffVisible>");
}
