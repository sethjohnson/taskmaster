import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isTaskForToday,
  isTaskInErrandsView,
  isTaskInReadyView,
  resolveApprovedStatus,
  resolveKeepOpenStatus,
} from '../src/shared/dates.ts';
import {
  getSurfaceInboxInViews,
  getSurfaceReviewInViews,
  setSurfaceInboxInViews,
  setSurfaceReviewInViews,
} from '../web/src/inboxSurface.ts';

test('getSurfaceInboxInViews and getSurfaceReviewInViews default to true and persist updates', () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };

  assert.equal(getSurfaceInboxInViews(mockStorage), true);
  assert.equal(getSurfaceReviewInViews(mockStorage), true);

  setSurfaceInboxInViews(false, mockStorage);
  setSurfaceReviewInViews(false, mockStorage);
  assert.equal(getSurfaceInboxInViews(mockStorage), false);
  assert.equal(getSurfaceReviewInViews(mockStorage), false);

  setSurfaceInboxInViews(true, mockStorage);
  setSurfaceReviewInViews(true, mockStorage);
  assert.equal(getSurfaceInboxInViews(mockStorage), true);
  assert.equal(getSurfaceReviewInViews(mockStorage), true);
});

test('isTaskForToday, isTaskInReadyView, and isTaskInErrandsView honor includeTriage, includeReview, and defer gates', () => {
  const nowIso = '2026-12-03T20:00:00.000Z';

  const triageToday = {
    status: 'triage' as const,
    defer_at: null,
    planned_for: '2026-12-03',
    deadline_at: null,
    is_list: false,
    area: 'admin',
  };
  assert.equal(isTaskForToday(triageToday, nowIso), false);
  assert.equal(isTaskForToday(triageToday, nowIso, { includeTriage: false }), false);
  assert.equal(isTaskForToday(triageToday, nowIso, { includeTriage: true }), true);
  assert.equal(isTaskInReadyView(triageToday, nowIso, { includeTriage: true }), true);
  assert.equal(isTaskInReadyView(triageToday, nowIso, { includeTriage: false }), false);

  // Tentatively completed task surfaces immediately on Today and Ready even if originally deferred to move week
  const tentativeMoveTask = {
    status: 'in_review' as const,
    defer_at: '2026-12-16',
    planned_for: null,
    deadline_at: null,
    is_list: false,
    area: 'move',
  };
  assert.equal(isTaskForToday(tentativeMoveTask, nowIso), false);
  assert.equal(isTaskForToday(tentativeMoveTask, nowIso, { includeReview: true }), true);
  assert.equal(isTaskInReadyView(tentativeMoveTask, nowIso, { includeReview: true }), true);
  assert.equal(isTaskInReadyView(tentativeMoveTask, nowIso, { includeReview: false }), false);

  const triageErrand = {
    status: 'triage' as const,
    is_list: false,
    area: 'errands',
  };
  assert.equal(isTaskInErrandsView(triageErrand, { includeTriage: true }), true);
  assert.equal(isTaskInErrandsView(triageErrand, { includeTriage: false }), false);

  const reviewErrand = {
    status: 'in_review' as const,
    is_list: true,
    area: 'house',
  };
  assert.equal(isTaskInErrandsView(reviewErrand, { includeReview: true }), true);
  assert.equal(isTaskInErrandsView(reviewErrand, { includeReview: false }), false);
});

test('resolveApprovedStatus and resolveKeepOpenStatus restore prior or schedule-appropriate open states', () => {
  const nowIso = '2026-12-03T20:00:00.000Z';
  assert.equal(resolveApprovedStatus({ defer_at: null }, nowIso), 'ready');
  assert.equal(resolveApprovedStatus({ defer_at: '2026-12-03' }, nowIso), 'ready');
  assert.equal(resolveApprovedStatus({ defer_at: '2026-12-16' }, nowIso), 'deferred');

  assert.equal(
    resolveKeepOpenStatus({ defer_at: '2026-12-16', review_previous_status: 'deferred' }, nowIso),
    'deferred',
  );
  assert.equal(
    resolveKeepOpenStatus({ defer_at: null, review_previous_status: 'waiting_on_human' }, nowIso),
    'waiting_on_human',
  );
  assert.equal(
    resolveKeepOpenStatus({ defer_at: '2026-12-02', review_previous_status: 'deferred' }, nowIso),
    'ready',
  );
});
