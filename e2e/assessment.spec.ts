// Placement and unit tests on a small phone (375x667): a test never plants review cards, the
// placement report tells the learner where they start in plain words, Settings tells the truth
// about the recorded voice, and the small tap targets are big enough for a thumb.
import { expect, test, type Page } from '@playwright/test';
import { answerCurrentExercise, currentExercise, seedSettings } from './helpers';

test.use({ viewport: { width: 375, height: 667 } });

/** Counts every attempt to play sound, and whether the page had a user gesture before it. */
async function watchAudio(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __plays: { gesture: boolean }[] };
    w.__plays = [];
    const gesture = () => !!(navigator as unknown as { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive;
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      w.__plays.push({ gesture: gesture() });
      return origPlay.call(this);
    };
    if ('speechSynthesis' in window) {
      const synth = window.speechSynthesis;
      const origSpeak = synth.speak.bind(synth);
      synth.speak = (u: SpeechSynthesisUtterance) => {
        w.__plays.push({ gesture: gesture() });
        origSpeak(u);
      };
    }
  });
}

async function playsWithoutGesture(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __plays: { gesture: boolean }[] }).__plays.filter((p) => !p.gesture).length);
}

/** Answers the current test question wrongly. Returns false when no question is on screen. */
async function answerWrong(page: Page): Promise<boolean> {
  const ex = (await currentExercise(page)) as
    | (Awaited<ReturnType<typeof currentExercise>> & { tokens?: string[]; answer?: number | string[] })
    | null;
  if (!ex) return false;
  if (ex.kind === 'mcq' || ex.kind === 'listen') {
    const n = (ex.options ?? []).length;
    await page.locator('.session-body .options button.option').nth(((ex.answer as number) + 1) % n).click();
  } else if (ex.kind === 'translate') {
    await page.locator('.session-body textarea').fill('zzz qqq');
  } else if (ex.kind === 'order') {
    // Every tile, in reverse order: never the sentence.
    const tokens = [...(ex.tokens ?? [])].reverse();
    for (const t of tokens) {
      const tile = page.locator('.session-body .pl-bank button.pl-tile:not([disabled])', { hasText: t }).first();
      if (await tile.count()) await tile.click();
    }
  } else {
    throw new Error(`unexpected test question kind ${ex.kind}`);
  }
  await page.getByRole('button', { name: 'Check' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  return true;
}

async function savedState(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('bolo-urdu:v1') ?? '{}'));
}

test.describe('placement test', () => {
  test('a learner who gets everything wrong gets no review cards and starts at the first lesson', async ({ page }) => {
    await watchAudio(page);
    await seedSettings(page);
    await page.goto('/#/test/placement');
    await expect(page.getByText('10 questions per level')).toBeVisible();
    await page.getByRole('button', { name: 'Start the placement test' }).click();
    await expect(page.getByText(/question 1 of 10/)).toBeVisible();
    expect(await playsWithoutGesture(page)).toBe(0);
    for (let i = 0; i < 12; i++) if (!(await answerWrong(page))) break;
    await expect(page.getByRole('heading', { name: 'Start from the beginning' })).toBeVisible();
    await expect(page.getByText('No problem at all. Lesson 1 starts from the very first word.')).toBeVisible();
    // The first and main button starts lesson 1.
    const first = page.locator('.stack .btn').first();
    await expect(first).toHaveText('Start "Thank you, yes & no"');
    await expect(first).toHaveClass(/primary/);
    await expect(page.getByText(/Review what you missed/)).toHaveCount(0);
    await expect(page.getByText(/They now come first in your reviews/)).toHaveCount(0);
    await expect(page.getByText(/pass mark/i)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Words you will learn' })).toBeVisible();
    const s = await savedState(page);
    expect(Object.keys(s.cards ?? {})).toEqual([]);
    expect(s.placement).toBeUndefined();
    await page.goto('/#/learn');
    await expect(page.getByText(/due for review/)).toHaveCount(0);
    await page.screenshot({ path: 'test-results/assessment-learn-after-failed-placement.png' });
  });

  test('a learner who passes Level 1 and fails Level 2 is placed at Level 1', async ({ page }) => {
    await seedSettings(page);
    await page.goto('/#/test/placement');
    await page.getByRole('button', { name: 'Start the placement test' }).click();
    for (let i = 0; i < 12; i++) if (!(await answerCurrentExercise(page))) break;
    await expect(page.getByRole('heading', { name: 'Level 1 passed!' })).toBeVisible();
    await page.getByRole('button', { name: /Continue to Level 2/ }).click();
    for (let i = 0; i < 12; i++) if (!(await answerWrong(page))) break;
    await expect(page.getByRole('heading', { name: /^You placed at Level 1: / })).toBeVisible();
    await expect(page.getByText(/pass mark/i)).toHaveCount(0);
    await expect(page.getByText(/You already know Level 1\. We will start at "/)).toBeVisible();
    const before = await savedState(page);
    expect(Object.keys(before.cards ?? {})).toEqual([]);
    expect(before.placement).toBeUndefined(); // only Skip saves the level
    await page.screenshot({ path: 'test-results/assessment-placed-level-1.png' });
    await page.getByRole('button', { name: /Skip Level 1 and start/ }).click();
    const after = await savedState(page);
    expect(after.placement.level).toBe(1);
    expect(Object.keys(after.cards ?? {})).toEqual([]);
  });
});

test.describe('unit test', () => {
  test('waits until enough has been taught', async ({ page }) => {
    await seedSettings(page);
    await page.goto('/#/test/unit/wu1');
    await expect(page.getByText('Finish one more lesson to unlock this test')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start the test' })).toHaveCount(0);
  });
});

test.describe('audio wording', () => {
  test('Settings says the recorded voice is built in', async ({ page }) => {
    await seedSettings(page);
    await page.goto('/#/settings');
    await expect(page.getByText('Recorded Pakistani Urdu voice: built in. Nothing to install.')).toBeVisible();
    await expect(page.getByText(/No recorded native-speaker audio is bundled/)).toHaveCount(0);
    await page.goto('/#/speak');
    await expect(page.getByText('Recorded (built in)')).toBeVisible();
  });
});

test.describe('tap targets and small-screen layout', () => {
  test('the welcome link and the microphone settings link are at least 44px high', async ({ page }) => {
    await watchAudio(page);
    await page.goto('/#/learn');
    const welcome = page.getByRole('button', { name: 'I already know some Urdu' });
    await expect(welcome).toBeVisible();
    expect((await welcome.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await playsWithoutGesture(page)).toBe(0);

    await page.evaluate(() => localStorage.clear());
    await seedSettings(page);
    await page.goto('/#/speak');
    const mic = page.getByRole('link', { name: 'Microphone & privacy settings' });
    await expect(mic).toBeVisible();
    expect((await mic.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await playsWithoutGesture(page)).toBe(0);
  });

  test('word chips in the speaker bubble are 44px; pairs tiles hold their Urdu at Text size Larger', async ({ page }) => {
    await seedSettings(page, { textScale: 1.3 });
    await page.goto('/#/lesson/w1');
    await page.getByRole('button', { name: 'Start lesson' }).click();
    let chips = 0;
    let pairs = 0;
    for (let step = 0; step < 40; step++) {
      const words = page.locator('.pl-bubble .pl-hint-word');
      for (const box of await words.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) {
        expect(box).toBeGreaterThanOrEqual(44);
        chips++;
      }
      const tiles = page.locator('.session-body button.pl-match');
      if ((await tiles.count()) > 0 && pairs === 0) {
        await page.screenshot({ path: 'test-results/assessment-pairs-larger-text.png' });
        const outside = await tiles.evaluateAll((els) =>
          els.flatMap((t) => {
            const u = t.querySelector('.pl-match-urdu');
            if (!u) return [];
            const a = t.getBoundingClientRect();
            const b = u.getBoundingClientRect();
            return b.top >= a.top - 0.5 && b.bottom <= a.bottom + 0.5 && b.left >= a.left - 0.5 && b.right <= a.right + 0.5 ? [] : [`${u.textContent}: ${JSON.stringify(b)} in ${JSON.stringify(a)}`];
          }),
        );
        expect(outside).toEqual([]);
        pairs = await tiles.locator('.pl-match-urdu').count();
      }
      if (!(await answerCurrentExercise(page))) break;
    }
    expect(pairs).toBeGreaterThan(0);
    console.info(`checked ${chips} bubble word chips and ${pairs} pairs tiles`);
  });
});
