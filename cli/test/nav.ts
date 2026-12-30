import type { Page } from "playwright";

/** Follows a link of the sidebar as a reader does: on a narrow screen from the Contents drawer, unfolding what hides it. */
export async function follow(page: Page, href: string): Promise<void> {
  const toggle = page.locator(".q-toc__toggle");
  if (await toggle.isVisible() && await toggle.getAttribute("aria-expanded") === "false") {
    await toggle.dispatchEvent("click"); // click() would first scroll the page under the sticky bar; a finger does not
    // Until the drawer is painted, Chromium still sends clicks to a graph iframe under it.
    await page.evaluate(async () => { for (let i = 0; i < 2; i += 1) await new Promise(requestAnimationFrame); });
  }
  const link = page.locator(`.q-toc__body a[href="${href}"]`).first();
  const folds = page.locator(".q-toc__body li", { has: page.locator(`:scope > ul a[href="${href}"]`) }).locator('> .q-toc__row > .q-toc__fold[aria-expanded="false"]');
  while (!(await link.isVisible()) && await folds.count()) await folds.first().click();
  await link.click();
}

/** The groups of the sidebar and the top rows of each. */
export const sidebar = (page: Page): Promise<Record<string, string[]>> => page.locator(".q-toc__group").evaluateAll((groups) => Object.fromEntries(groups.map((group) => [
  group.textContent!,
  [...group.nextElementSibling!.querySelectorAll(":scope > .q-toc__tree > li > .q-toc__row > a")].map((link) => link.textContent!),
])));
