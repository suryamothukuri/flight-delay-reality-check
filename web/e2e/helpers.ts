import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";

type Row = Record<string, unknown>;

/** Reads a synced file straight from disk, decoding tables here rather than with the site's code. */
export const file = (name: string) => JSON.parse(readFileSync(new URL(`../dist/data/${name}`, import.meta.url), "utf8"));
export const rows = (table: { columns: string[]; rows: unknown[][] }): Row[] =>
  table.rows.map((row) => Object.fromEntries(table.columns.map((name, i) => [name, row[i]])));
export const sum = (list: Row[], name: string) => list.reduce((total, row) => total + Number(row[name]), 0);
export const pct = (value: number, digits = 1) => `${(value * 100).toFixed(digits)}%`;
export const whole = (value: number) => value.toLocaleString("en-US");

/** Collects console errors, page errors, failed requests and requests to other hosts. */
export function watch(page: Page) {
  const problems: string[] = [];
  const paths: string[] = [];
  page.on("console", (message) => message.type() === "error" && problems.push(`console: ${message.text()}`));
  page.on("pageerror", (error) => problems.push(`page: ${error.message}`));
  page.on("requestfailed", (request) => problems.push(`failed: ${request.url()}`));
  page.on("response", (response) => response.status() >= 400 && problems.push(`${response.status()}: ${response.url()}`));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol === "data:" || url.protocol === "blob:") return;
    if (url.host !== "localhost:4173") problems.push(`outside request: ${request.url()}`);
    paths.push(url.pathname.slice(1) || "index.html");
  });
  return { problems, paths };
}

export async function settled(page: Page) {
  await expect(page.locator("#view")).toBeVisible();
  await expect(page.getByText(/^Loading/)).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}
