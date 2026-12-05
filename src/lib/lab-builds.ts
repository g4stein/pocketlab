/**
 * Test fixtures for a real fail → fix → pass case: a fictional shop checkout
 * in two versions. Both are served by whatever PocketLab deployment is live, so
 * the deployment commit is shared by v1 and v2; the version is the fixture.
 *
 *   v1  the Pay row has a 520 px minimum width and the page clips horizontal
 *       overflow, so on a phone the Pay button is off-screen and unreachable
 *       (fine on a laptop).
 *   v2  the same page with the row allowed to wrap: Pay is visible and tappable.
 *
 * Runs on these pages are team-run (the team owns the target), never traction.
 */
export const LAB_BUILDS = ["v1", "v2"] as const;
export type LabBuild = (typeof LAB_BUILDS)[number];

export const LAB_TASK = "Add one Masala Chai box, enter a name and a phone number, then tap Pay. Pass if the order confirmation appears.";

export function isLabBuild(b: string): b is LabBuild {
  return (LAB_BUILDS as readonly string[]).includes(b);
}

/** What changed between the builds, shown on the page and in the order task. */
export const LAB_CHANGE = "v2 lets the price and Pay row wrap on narrow screens (v1 forced it to 520 px).";
