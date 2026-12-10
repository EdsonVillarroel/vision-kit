import { expect, test } from '@playwright/test';
import { apiGet, apiToken, loginUI, trackApiErrors, USERS } from './helpers';

test('alta de cliente con solo nombre y apellido', async ({ page, request }) => {
  const errors = trackApiErrors(page);
  const lastName = `E2E-${Date.now()}`;

  await loginUI(page, USERS.optician);
  await page.goto('/patients/new');
  await page.getByLabel('Nombre').first().fill('Lucía');
  await page.getByLabel('Apellido').fill(lastName);

  const created = page.waitForResponse((r) => r.url().endsWith('/patients') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Crear Paciente' }).click();
  const res = await created;
  expect(res.status(), await res.text()).toBe(201);

  const { token } = await apiToken(request, USERS.admin);
  const patients = await apiGet<{ lastName: string }[]>(request, token!, '/patients');
  expect(patients.some((p) => p.lastName === lastName)).toBe(true);
  expect(errors).toEqual([]);
});
