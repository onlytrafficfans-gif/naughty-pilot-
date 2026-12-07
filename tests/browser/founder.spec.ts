import { test, expect } from "@playwright/test";
test("founder controls preserve cockpit and enforce pause and explicit approval", async ({
  page,
  context,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Sign in", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Create account", exact: true }),
  ).toHaveCount(0);
  await page.getByLabel("Email address").fill("founder@example.com");
  await page.getByLabel("Password", { exact: true }).fill("fixture-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Command Center" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Founder controls", exact: true })
    .click();
  const controls = page.getByRole("region", { name: "Founder controls" });
  await expect(
    controls.getByText("Real spending is disabled for this planning workflow.", { exact: false }),
  ).toBeVisible();
  if (
    await controls.getByRole("button", { name: "Resume planning" }).isEnabled()
  )
    await controls.getByRole("button", { name: "Resume planning" }).click();
  await expect(
    controls.getByRole("button", { name: "Generate proposal" }),
  ).toBeEnabled();
  await controls.getByLabel("Campaign budget (USD)").fill("10");
  await controls.getByLabel("Daily cap (USD, UTC)").fill("5");
  await controls
    .getByRole("button", { name: "Approve revision 1 and budget" })
    .click();
  await expect(controls.getByText(/Revision 1 · approved/)).toBeVisible();
  await controls.getByLabel("Brief").fill("Create a planning proposal");
  await controls.getByRole("button", { name: "Generate proposal" }).click();
  await expect(
    controls.getByText("Browser fixture proposal", { exact: true }),
  ).toBeVisible();
  await controls.getByRole("button", { name: "Emergency pause" }).click();
  await expect(
    controls.getByRole("button", { name: "Generate proposal" }),
  ).toBeDisabled();
  await expect(controls.getByText(/Revision 1 · paused/)).toBeVisible();
  const admin = await (await context.request.get("/api/cockpit/admin")).json();
  expect(admin.controls.real_spending_enabled).toBe(false);
  expect(admin.controls.paused).toBe(true);
  expect(errors).toEqual([]);
  await page.screenshot({
    path: info.outputPath("founder-controls.png"),
    fullPage: true,
  });
});

test('founder sign-in reveals missing setup and recovers when the API is ready', async ({ page }) => {
  const issues: string[] = [];
  page.on('pageerror', e => issues.push(e.message));
  await page.route('**/api/cockpit/auth/me', route => route.fulfill({
    status: 503, contentType: 'application/json',
    body: JSON.stringify({ error: 'Backend setup required: NP_ADMIN_USER_ID.', code: 'BACKEND_NOT_CONFIGURED' }),
  }));
  await page.goto('/');
  await expect(page).toHaveTitle(/Naughty Pilot/);
  await expect(page.getByRole('alert')).toContainText('Backend setup required: NP_ADMIN_USER_ID.');
  await expect(page.getByRole('button', { name: 'Create account', exact: true })).toHaveCount(0);
  await page.unroute('**/api/cockpit/auth/me');
  await page.getByLabel('Email address').fill('founder@example.com');
  await page.getByLabel('Password', { exact: true }).fill('fixture-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Command Center' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Command Center' })).toBeVisible();
  expect(issues).toEqual([]);
});

test('founder sign-in handles a hosting error page without a JSON crash', async ({ page }, info) => {
  await page.route('**/api/cockpit/auth/**', route => route.fulfill({ status: 503, contentType: 'text/plain', body: 'The page could not be found' }));
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('sign-in service is unavailable');
  await page.getByLabel('Email address').fill('founder@example.com');
  await page.getByLabel('Password', { exact: true }).fill('fixture-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('sign-in service is unavailable');
  await expect(page.getByRole('alert')).not.toContainText('Unexpected token');
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled();
  await page.screenshot({ path: `/tmp/np-founder-auth-${info.project.name}.png` });
});

test("Command Center generates and saves copy and previews a provider quote", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await page.getByLabel("Email address").fill("founder@example.com");
  await page.getByLabel("Password", { exact: true }).fill("fixture-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Command Center" })).toBeVisible();
  await page.screenshot({ path: `/tmp/np-x-${info.project.name}.png` });
  await page.getByRole("button", { name: "Founder controls", exact: true }).click();
  const resume = page.getByRole("button", { name: "Resume planning" });
  await expect(resume).toBeVisible();
  if (await resume.isEnabled()) await resume.click();
  await expect(page.getByRole("button", { name: "Generate proposal" })).toBeEnabled();
  await page.goto("/home");
  await page.getByRole("button", { name: "Create Content", exact: true }).click();
  await page.getByLabel("Brief", { exact: true }).fill("Write a short launch caption.");
  await page.getByRole("button", { name: "Run tool" }).click();
  await expect(page.getByText("Creative fixture copy", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Save copy to Content Library" }).click();
  await expect(page.getByRole("button", { name: "Saved to Content Library" })).toBeDisabled();
  await page.getByRole("button", { name: "Open Content Library" }).click();
  await page.reload();
  await expect(page.getByText("Creative fixture copy", { exact: true }).first()).toBeVisible();
  await page.goto("/traffic-engine");
  await expect(page.getByText("Provider fixture", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Select offer 1" }).click();
  await page.getByLabel("OnlyFans account").selectOption("10");
  await page.getByLabel("Subscribers", { exact: true }).fill("5");
  await page.getByRole("button", { name: "Get OnlyTraffic quote" }).click();
  await expect(page.getByText("Eligible · $10.00 total · $2.00 per subscriber")).toBeVisible();
  expect(errors).toEqual([]);
});

test("owner can authorize and submit a fixture CPC launch", async ({ page }, info) => {
  await page.goto("/");
  await page.getByLabel("Email address").fill("founder@example.com");
  await page.getByLabel("Password", { exact: true }).fill("fixture-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Founder controls", exact: true }).click();
  const resume = page.getByRole("button", { name: "Resume planning" });
  await expect(resume).toBeVisible();
  if (await resume.isEnabled()) await resume.click();
  await expect(page.getByRole("button", { name: "Generate proposal" })).toBeEnabled();
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Media buying permissions" })).toBeVisible();
  await expect(page.getByLabel("Authorize OnlyTraffic spending")).toBeVisible();
  await page.getByLabel("Authorize OnlyTraffic spending").check();
  await page.getByLabel("Per-operation commitment limit (USD)", { exact: true }).fill("100");
  await page.getByLabel("Daily commitment limit (USD)", { exact: true }).fill("500");
  await page.getByLabel("Monthly commitment limit (USD)", { exact: true }).fill("1000");
  const saved = page.waitForResponse((response) => response.url().endsWith("/api/cockpit/execution/settings") && response.request().method() === "PUT", { timeout: 5000 });
  await page.getByRole("button", { name: "Save permissions" }).click();
  const saveResponse = await saved;
  expect(saveResponse.ok(), await saveResponse.text()).toBe(true);
  await expect(page.getByText("Permissions saved.")).toBeVisible();
  await page.goto("/traffic-engine");
  await page.getByRole("button", { name: "Test connection", exact: true }).click();
  await expect(page.getByText("Connected · $500.00 in wallet")).toBeVisible();
  await page.getByRole("button", { name: "Load CPC buying options" }).click();
  await page.getByLabel("OnlyTraffic creative").selectOption("cpcr_fixture");
  await page.getByLabel("Campaign name", { exact: true }).fill(`Fixture ${info.project.name}`);
  await page.getByLabel("Total budget (USD)", { exact: true }).fill("100");
  await page.getByLabel("Daily budget (USD)", { exact: true }).fill("20");
  await page.getByLabel("Maximum bid per click (USD)", { exact: true }).fill("0.20");
  await page.getByRole("button", { name: "Queue launch" }).click();
  await expect(page.getByText("cpc launch · submitted · $100.00 · cpcp_fixture", { exact: true }).last()).toBeVisible();
  await page.screenshot({ path: info.outputPath("execution.png"), fullPage: true });
});
