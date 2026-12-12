// Boards: the files, and which boards a person has and which Spaces a board shows (pull: a board
// names its Spaces; a Space does not know which boards show it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBoard } from '../server/kinds/board.ts';
import { parseSpace, serializeSpace } from '../server/format.ts';
import { ALL_BOARD, boardDefs, boardSpaceIds, boardsFor, familyIds, findBoard, primarySpace, shownElsewhere, type BoardSpace } from '../shared/boards.ts';

const m = (...emails: string[]) => emails.map(email => ({ email }));
const space = (id: string, members: { email: string }[], files: ReturnType<typeof parseBoard>[] = [], boardList: string[] = []): BoardSpace =>
  ({ id, members, boards: boardDefs(id, id.toUpperCase(), members.length > 1, files), boardList });

const family = space('family', m('a@x', 'b@x', 'c@x'), [parseBoard('title: Home\nspaces: [study, a]\n', 'home')]);
const study = space('study', m('a@x', 'c@x'));
const a = space('a', m('a@x'));
const b = space('b', m('b@x'), [], ['mine', 'family/home']);
const all = [a, b, family, study];

test('a board file: defaults, spaces, bad values', () => {
  assert.deepEqual(parseBoard('', 'x'), { name: 'x', title: null, view: null, spaces: null, extra: {} });
  assert.deepEqual(parseBoard('spaces: all\nlayout: big\n', 'x').spaces, 'all');
  assert.deepEqual(parseBoard('spaces: [a, a, b]\n', 'x').spaces, ['a', 'b']);
  assert.throws(() => parseBoard('view: wide\n', 'x'));
  assert.throws(() => parseBoard('spaces: a\n', 'x'));
});

test('built-in boards: a family board of a shared Space, everything for a personal one', () => {
  assert.deepEqual(study.boards, [{ space: 'study', name: 'board', title: 'STUDY', view: 'family', spaces: ['study'] }]);
  assert.deepEqual(a.boards, [{ space: 'a', name: 'board', title: 'My board', view: 'personal', spaces: 'all' }]);
  assert.deepEqual(family.boards[0]!.spaces, ['family', 'study', 'a']); // its own Space first
});

test('space.yaml keeps the board list', () => {
  const s = parseSpace('name: B\ntimezone: UTC\nboards: [mine, family/home]\nmembers: []\n');
  assert.deepEqual(s.boards, ['mine', 'family/home']);
  assert.match(serializeSpace(s), /boards:/);
  assert.deepEqual(parseSpace('name: B\ntimezone: UTC\nmembers: []\n').boards, []);
});

test('references, primary Space, Spaces shown elsewhere', () => {
  assert.equal(findBoard(all, 'family/home'), family.boards[0]);
  assert.equal(findBoard(all, 'family'), family.boards[0]);
  assert.equal(findBoard(all, 'home', 'family'), family.boards[0]);
  assert.equal(findBoard(all, 'family/nope'), undefined);
  assert.equal(primarySpace('A@x', all), a);
  assert.equal(primarySpace('z@x', all), undefined);
  assert.equal(shownElsewhere('study', all), true);
  assert.equal(shownElsewhere('family', all), false);
  assert.deepEqual(familyIds('family', all), ['family', 'study', 'a']);
  assert.deepEqual(familyIds('a', all), ['a']);
});

test('a viewer gets only the Spaces they can see', () => {
  assert.deepEqual(boardSpaceIds(family.boards[0]!, [family, study]), ['family', 'study']);
  assert.deepEqual(boardSpaceIds(a.boards[0]!, [a, family]), ['a', 'family']);
});

test('the sidebar: the primary Space list, or the default', () => {
  // the default: their own board, then family boards not shown on another one
  assert.deepEqual(boardsFor('a@x', all).map(x => `${x.space}/${x.name}`), ['a/board', 'family/home']);
  // a list, missing references skipped
  const b2 = { ...b, boardList: ['family/home', 'nope', 'b/board'] };
  assert.deepEqual(boardsFor('b@x', [b2, family, study]).map(x => `${x.space}/${x.name}`), ['family/home', 'b/board']);
  // "mine" is not a board of b: skipped; the family board stays
  assert.deepEqual(boardsFor('b@x', all).map(x => `${x.space}/${x.name}`), ['family/home']);
  // no primary Space: everything, then the family boards
  assert.deepEqual(boardsFor('c@x', all), [ALL_BOARD, family.boards[0]]);
});
