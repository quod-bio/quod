import type { Page } from "playwright";

/** Follows a link of the sidebar as a reader does: on a narrow screen from the Contents drawer, unfolding what hides it. */
export async function follow(page: Page, href: string): Promise<void> {
  const toggle = page.locator(".q-toc__toggle");
  const drawer = await toggle.isVisible();
  if (drawer && await toggle.getAttribute("aria-expanded") === "false") {
    await toggle.dispatchEvent("click"); // click() would first scroll the page under the sticky bar; a finger does not
    // Until the drawer is painted, Chromium still sends clicks to a graph iframe under it.
    await page.evaluate(async () => { for (let i = 0; i < 2; i += 1) await new Promise(requestAnimationFrame); });
  }
  const link = page.locator(`.q-toc__body a[href="${href}"]`).first();
  const folds = page.locator(".q-toc__body li", { has: page.locator(`:scope > ul a[href="${href}"]`) }).locator('> .q-toc__row > .q-toc__fold[aria-expanded="false"]');
  while (!(await link.isVisible()) && await folds.count()) await folds.first().click();
  await link.click();
  // Under load two frames are not always enough. A link closes the drawer, so one that is still open missed the click.
  for (let tries = 0; drawer && tries < 5 && await toggle.getAttribute("aria-expanded") === "true"; tries += 1) await link.click();
}

/** Waits until the page rests with `selector` just below its sticky bars, or as near as the end of the page lets it. */
export const landed = (page: Page, selector: string) => page.waitForFunction((wanted) => {
  const node = document.querySelector(wanted);
  if (!node) return false;
  const margin = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) + parseFloat(getComputedStyle(node).scrollMarginTop);
  const off = node.getBoundingClientRect().top - margin;
  const ends = scrollY <= 1 ? off <= 2 : innerHeight + scrollY >= document.documentElement.scrollHeight - 2 && off > 0 && off < innerHeight;
  return Math.abs(off) <= 2 || ends;
}, selector);

/** The parts of the page from the top down, and how often each graph is on it. */
export const outline = (page: Page): Promise<{ parts: string[]; graphs: string[] }> => page.evaluate(() => ({
  parts: [...document.querySelectorAll<HTMLElement>("main > [id]")].filter((node) => node.checkVisibility()).map(({ id }) => id),
  graphs: [...document.querySelectorAll<HTMLElement>("[data-graph]")].filter((node) => node.checkVisibility()).map(({ id }) => id),
}));

/** The groups of the sidebar and the top rows of each. */
export const sidebar = (page: Page): Promise<Record<string, string[]>> => page.locator(".q-toc__group").evaluateAll((groups) => Object.fromEntries(groups.map((group) => [
  group.textContent!,
  [...group.nextElementSibling!.querySelectorAll(":scope > .q-toc__tree > li > .q-toc__row > a")].map((link) => link.textContent!),
])));
