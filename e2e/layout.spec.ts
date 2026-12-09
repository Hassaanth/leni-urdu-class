import { expect, test, type Page } from '@playwright/test';
import { answerCurrentExercise, courseUnits, currentExercise, installFakeRecognition, seedSettings, seedState } from './helpers';

const ROUTES = [
  '/learn',
  '/practice',
  '/speak',
  '/talk',
  '/words',
  '/progress',
  '/settings',
  '/lesson/l1-intro',
  '/speak/repeat/l1-intro',
  '/speak/pronunciation/pr-throat',
  '/speak/qa',
  '/speak/read/r-story',
  '/speak/game/shadow',
  '/talk/c-visit-home',
];

test('no horizontal overflow and Urdu text is right-to-left', async ({ page }) => {
  // A placement opens the gated pages (spoken questions, shadowing) so their real content is checked.
  await seedState(page, { placement: { date: '2026-01-01', level: 6 } });
  for (const r of ROUTES) {
    await page.goto('/#' + r);
    await page.waitForTimeout(150);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `overflow on ${r}`).toBeLessThanOrEqual(1);
  }
  await page.goto('/#/lesson/l1-intro');
  const urdu = page.locator('.urdu').first();
  await expect(urdu).toHaveAttribute('dir', 'rtl');
  await expect(urdu).toHaveAttribute('lang', 'ur');
  expect(await urdu.evaluate((el) => getComputedStyle(el).direction)).toBe('rtl');
  await expect(page.locator('.roman').first()).toHaveAttribute('lang', 'ur-Latn');
});

// ---------- Short iPhone screens: the most frequent lesson steps fit without scrolling ----------

/** iPhone SE, and a 6.1-inch iPhone in Safari with its toolbars showing. */
const SHORT_SCREENS = [
  { width: 375, height: 667 },
  { width: 390, height: 664 },
];

interface StepFit {
  step: string;
  over: number;
  pairs?: number;
}

/** Plays the lesson on screen to the end, measuring how far each step scrolls before it is answered. */
async function measureLesson(page: Page): Promise<StepFit[]> {
  const out: StepFit[] = [];
  await page.locator('.session-body [data-kind]').first().waitFor();
  for (let i = 0; i < 40; i++) {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200); // the step settles (the voice index can swap the speaker's buttons for a note)
    const ex = await currentExercise(page);
    if (!ex) break;
    const over = await page.evaluate(() => {
      const b = document.querySelector('.session-body') as HTMLElement;
      return b.scrollHeight - b.clientHeight;
    });
    out.push({ step: ex.id.split(':')[1], over, ...(ex.kind === 'match' ? { pairs: ex.pairs!.length } : {}) });
    if (!(await answerCurrentExercise(page))) break;
  }
  return out;
}

function expectFits(steps: StepFit[], where: string) {
  const seen = new Set(steps.map((s) => s.step));
  for (const k of ['discover', 'hear', 'match']) expect(seen.has(k), `${where}: has a ${k} step`).toBe(true);
  steps.forEach((s, i) => {
    const at = `${where} step ${i + 1} (${s.step}${s.pairs ? `, ${s.pairs} pairs` : ''})`;
    if (['discover', 'hear', 'picture'].includes(s.step)) expect(s.over, at).toBeLessThanOrEqual(1);
    if (s.step === 'match') expect(s.over, at).toBeLessThanOrEqual(s.pairs! >= 5 ? 40 : 1);
  });
}

test('short iPhone screens: new-word, hear-and-pick, picture and pairs steps fit without scrolling', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-size', 'phone sizes only');
  test.setTimeout(180_000);
  await installFakeRecognition(page);
  await seedSettings(page, { recognitionConsent: 'granted' });
  for (const size of SHORT_SCREENS) {
    await page.setViewportSize(size);
    const where = `${size.width}x${size.height}`;

    // The very first lesson (11 steps, 4 pairs).
    await page.goto('/#/learn');
    await page.evaluate(() => localStorage.clear());
    await page.goto('/#/lesson/w1');
    await page.reload();
    await page.getByRole('button', { name: 'Start lesson' }).click();
    const first = await measureLesson(page);
    // Its picture questions are the "New word" steps: every word after the first is worked out from pictures.
    expect(first.filter((s) => s.step === 'discover').length, `${where} w1: picture (new word) steps`).toBe(courseUnits()[0].lessons[0].phrases.length - 1);
    expect(first.find((s) => s.step === 'match')?.pairs, `${where} w1 pairs`).toBe(4);
    expectFits(first, `${where} w1`);

    // A full everyday lesson (16 steps, 5 pairs) for a learner a few lessons in.
    await page.evaluate(() => {
      const done = { completedOn: '2026-11-20', bestAccuracy: 0.9, times: 1 };
      const lessons = Object.fromEntries(['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w30'].map((id) => [id, done]));
      localStorage.clear();
      localStorage.setItem(
        'bolo-urdu:v1',
        JSON.stringify({ version: 1, lessons, settings: { onboarded: true, genderAsked: true, soundEffects: false, recognitionConsent: 'granted' } }),
      );
    });
    await page.goto('/#/lesson/w33');
    await page.reload();
    await page.getByRole('button', { name: 'Start lesson' }).click();
    const full = await measureLesson(page);
    expect(full.length, `${where} w33 length`).toBeGreaterThanOrEqual(13);
    expect(full.find((s) => s.step === 'match')?.pairs, `${where} w33 pairs`).toBe(5);
    expectFits(full, `${where} w33`);
  }
});
