// The learning engine in the browser: a word that is new is taught before it is asked, a lesson
// in parts keeps its place, and today's review comes first when enough is due (never as a lock).
import { expect, test, type Page } from '@playwright/test';
import { answerCurrentExercise, courseUnits, currentExercise, installFakeRecognition, seedState } from './helpers';

const DONE = { completedOn: '2026-01-01', bestAccuracy: 1, times: 1 };
const units = courseUnits();
const lessons = units.flatMap((u) => u.lessons);

/** A card answered right once, long ago: known, and due again. */
const dueCard = (id: string) => ({ id, introducedOn: '2026-01-01', box: 1, correct: 1, incorrect: 0, streak: 1, lastReviewed: '2026-01-01', lastResult: 'correct', due: '2026-01-02', recent: ['c'] });
/** A card answered right and not due for years: known, never in the way. */
const knownCard = (id: string) => ({ ...dueCard(id), box: 7, due: '2099-01-01' });

/** Every lesson before `lessonId` finished, every unit review done, and the words of those lessons known. */
function progressBefore(lessonId: string, card: (id: string) => unknown = knownCard) {
  const at = lessons.findIndex((l) => l.id === lessonId);
  const before = lessons.slice(0, at);
  return {
    lessons: Object.fromEntries(before.map((l) => [l.id, DONE])),
    cards: Object.fromEntries(before.flatMap((l) => l.phrases).map((p) => [p.id, card(p.id)])),
    unitReviews: Object.fromEntries(units.map((u) => [u.id, '2026-01-01'])),
  };
}

type Step = { kind: string; id: string; phrase?: { id: string; roman: string; note?: string }; phraseIds?: string[] };
const stepNow = async (page: Page) => (await currentExercise(page)) as Step | null;

test('a word that is new is taught first: Leni\'s card for "mein", with its note, comes before any question on it', async ({ page }) => {
  await installFakeRecognition(page);
  // The sentence lesson that first uses "mein" (in), which is written like "main" (I) in Urdu.
  const lesson = lessons.find((l) => l.kind === 'build' && l.phrases.some((p) => p.roman.toLowerCase() === 'mein')) ?? lessons.find((l) => l.id === 'b7')!;
  const mein = lesson.phrases.find((p) => p.roman.toLowerCase() === 'mein')!;
  expect(mein, 'the lesson teaches mein').toBeTruthy();
  await seedState(page, progressBefore(lesson.id), { recognitionConsent: 'granted' });
  await page.goto(`/#/lesson/${lesson.id}`);
  await page.getByRole('button', { name: /^(Start lesson|Practise again)$/ }).click();
  let cardAt = -1;
  let askedAt = -1;
  for (let i = 0; i < 60; i++) {
    const ex = await stepNow(page);
    if (!ex) break;
    if (cardAt < 0 && ex.kind === 'intro' && ex.phrase?.id === mein.id) {
      cardAt = i;
      // the card is on screen, with the word and the note that tells it apart from "main"
      await expect(page.locator('.session-body')).toContainText(/mein/i);
      expect(ex.phrase.note && ex.phrase.note.length > 0, 'the card carries its note').toBe(true);
    }
    const graded = !['intro', 'tip', 'pattern', 'dialogue', 'repeat', 'spokenQA', 'readAloud'].includes(ex.kind);
    if (askedAt < 0 && graded && (ex.phraseIds?.includes(mein.id) || ex.phrase?.id === mein.id)) askedAt = i;
    if (cardAt >= 0 && askedAt >= 0) break;
    if (!(await answerCurrentExercise(page))) break;
  }
  expect(cardAt, 'a card for mein').toBeGreaterThanOrEqual(0);
  expect(askedAt, 'mein is asked about').toBeGreaterThan(cardAt);
});

test('a lesson in parts: part 1 ends with "Continue to part 2", Learn shows the part, and a part left half-way carries on', async ({ page }) => {
  await installFakeRecognition(page);
  // The first situation lesson with more than four phrases is taught in parts of four.
  const lesson = lessons.find((l) => !l.kind && l.phrases.length > 4)!;
  const parts = Math.ceil(lesson.phrases.length / 4);
  await seedState(page, progressBefore(lesson.id), { learnerName: 'Sara', learnerGender: 'feminine', recognitionConsent: 'granted' });
  await page.goto(`/#/lesson/${lesson.id}`);
  await expect(page.getByText(`This lesson comes in ${parts} short parts.`, { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Start lesson' }).click();
  let steps = 0;
  for (let i = 0; i < 40; i++) {
    if (!(await answerCurrentExercise(page))) break;
    steps++;
  }
  expect(steps).toBeLessThanOrEqual(22);
  // part 1 is done, the lesson is not
  await expect(page.getByRole('heading', { name: `Part 1 of ${parts} done` })).toBeVisible();
  await expect(page.getByText('Part 1 done. Part 2 picks up where we stopped.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Lesson complete!' })).toHaveCount(0);
  const next = page.getByRole('button', { name: 'Continue to part 2' });
  await expect(next).toBeVisible();
  await expect(page.getByRole('button', { name: 'Back to course' })).toBeVisible();
  const saved = await page.evaluate((id) => {
    const st = JSON.parse(localStorage.getItem('bolo-urdu:v1')!);
    return { part: st.lessonParts?.[id], done: !!st.lessons[id] };
  }, lesson.id);
  expect(saved).toEqual({ part: { done: 1, of: parts }, done: false });

  // Learn shows where the learner is: the hero and the lesson row say "part 2 of N", the dot "2/N"
  await page.goto('/#/learn');
  await expect(page.locator('.card.hero')).toContainText(`part 2 of ${parts}`);
  const row = page.locator('a.lesson-item', { hasText: lesson.title });
  await expect(row).toContainText(`part 2 of ${parts}`);
  await expect(row.locator('.lesson-dot')).toHaveText(`2/${parts}`);
  await page.getByRole('link', { name: 'Continue learning' }).click();
  await expect(page).toHaveURL(new RegExp(`#/lesson/${lesson.id}$`));
  await page.getByRole('button', { name: `Continue: part 2 of ${parts}` }).click();
  // part 2 opens with a quick check of part 1
  const first = (await stepNow(page))!;
  expect(first.id).toContain(':p2:');
  expect(first.id).toContain(':prev:');
  await expect(page.getByText('Part 2. First a quick check of last time.')).toBeVisible();

  // leave part 2 after three steps: it carries on from the same step
  for (let i = 0; i < 3; i++) await answerCurrentExercise(page);
  const at = (await stepNow(page))!.id;
  await page.goto('/#/learn');
  await page.getByRole('link', { name: new RegExp(`^Continue: ${lesson.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).click();
  await expect(page.getByText(/You stopped at step 4 of \d+\. Carry on\?/)).toBeVisible();
  await page.getByRole('button', { name: 'Carry on' }).click();
  expect((await stepNow(page))!.id).toBe(at);
});

test("today's review comes first when 15 or more are due, and the next lesson is one tap away", async ({ page }) => {
  await installFakeRecognition(page);
  // Five word lessons done a long time ago: about twenty words due.
  const words = lessons.filter((l) => l.kind === 'words');
  const nextUp = words[5];
  await seedState(page, progressBefore(nextUp.id, dueCard), { recognitionConsent: 'granted' });
  await page.goto('/#/learn');
  const hero = page.locator('.card.hero');
  const reviewBtn = hero.getByRole('link', { name: "Today's review", exact: true });
  await expect(reviewBtn).toBeVisible();
  const meta = await hero.locator('.lp-hero-meta').innerText();
  const n = Number(/(\d+) words · about 2 minutes/.exec(meta)?.[1]);
  expect(n).toBeGreaterThanOrEqual(15);
  expect(n).toBeLessThanOrEqual(20);
  // never a lock: the next lesson is offered right under it, as a full-size tap target
  const skip = hero.getByRole('link', { name: 'Skip to the next lesson' });
  await expect(skip).toBeVisible();
  expect((await skip.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // the old "N phrases due for review" card now says what today's review is
  await expect(page.getByText(/phrases? due for review/)).toHaveCount(0);
  await expect(page.getByRole('link', { name: new RegExp(`Today's review: ${n} words`) })).toBeVisible();
  await skip.click();
  await expect(page).toHaveURL(new RegExp(`#/lesson/${nextUp.id}$`));
  await expect(page.getByRole('button', { name: 'Start lesson' })).toBeVisible();

  // the review itself: one short session, then the next lesson is the main button
  await page.goto('/#/learn');
  await reviewBtn.click();
  await expect(page).toHaveURL(/#\/practice\/review$/);
  await expect(page.locator('.session')).toBeVisible();
  const kinds: string[] = [];
  for (let i = 0; i < 30; i++) {
    const k = await answerCurrentExercise(page);
    if (!k) break;
    kinds.push(k);
  }
  expect(kinds.length).toBeLessThanOrEqual(12);
  expect(kinds.slice(0, 2)).toEqual(['match', 'match']);
  expect(kinds).not.toContain('translate');
  await expect(page.getByRole('heading', { name: "Today's review done" })).toBeVisible();
  const nextLesson = page.getByRole('link', { name: `Next lesson: ${nextUp.title}` });
  await expect(nextLesson).toBeVisible();
  await nextLesson.click();
  await expect(page).toHaveURL(new RegExp(`#/lesson/${nextUp.id}$`));
  // what was reviewed is no longer due today
  await page.goto('/#/learn');
  await expect(page.locator('.card.hero').getByRole('link', { name: "Today's review", exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Continue learning' })).toBeVisible();
});
