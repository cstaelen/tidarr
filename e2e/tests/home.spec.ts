import { expect } from "@playwright/test";

import { test } from "../test-isolation";

import mockMyMixesEmpty from "./mocks/my_mixes_empty.json";
import { countItems } from "./utils/search";

test("Tidarr Home : Should see the homepage and tabs", async ({ page }) => {
  await page.goto("/");

  await expect(page.getByTestId("logo")).toBeInViewport();

  await expect(page.getByText("Tidal Trends")).toBeVisible();
  await expect(page.getByText("My Mixes")).toBeVisible();
  await expect(page.getByText("My Favorites")).toBeVisible();
  await expect(page.getByText("My Playlists")).toBeVisible();

  // Trends
  await countItems(".MuiContainer-root", 59, page);

  // My mixes
  await page.getByText("My Mixes").click();
  await countItems(".MuiContainer-root", 17, page);

  // My playlists
  await page.getByText("My Playlists").click();
  await countItems(".MuiContainer-root", 3, page);

  // My favorites
  await page.getByText("My Favorites").click();
  await countItems(".MuiContainer-root", 55, page);
});

test("Tidarr Home : Should be able to sort playlists and favorites", async ({
  page,
}) => {
  await page.goto("/");

  await expect(page.getByTestId("logo")).toBeInViewport();

  // My playlists
  await page.getByText("My Playlists").click();
  await countItems(".MuiContainer-root", 3, page);

  await expect(page.getByTestId("item").first()).toContainText(
    "Mes titres Shazam",
  );

  await page.getByTestId("sort-selector").getByRole("combobox").click();
  await page.getByRole("option", { name: "Recently updated" }).click();

  await expect(page.getByTestId("item").first()).toContainText(
    "test clem à supprimer",
  );

  await page.getByTestId("sort-selector").getByRole("combobox").click();
  await page.getByRole("option", { name: "Alphabetical" }).click();

  await expect(page.getByTestId("item").first()).toContainText(
    "Discover Weekly",
  );

  // My favorites
  await page.getByText("My Favorites").click();
  await expect(page.getByTestId("sort-selector")).toHaveCount(4);
});

test("Tidarr Home : Should not crash when user has no mixes yet", async ({
  page,
}) => {
  // Tidal returns a TEXT_BLOCK module without pagedList in that case
  await page.route(
    "**/proxy/tidal/v1/pages/my_collection_my_mixes?*",
    async (route) => {
      await route.fulfill({ json: mockMyMixesEmpty });
    },
  );

  await page.goto("/");
  await page.getByText("My Mixes").click();

  await expect(page.getByRole("heading", { name: "My Mixes" })).toBeVisible();
  await expect(page.getByText("No result found")).toBeVisible();
  await expect(page.getByTestId("logo")).toBeInViewport();
});
