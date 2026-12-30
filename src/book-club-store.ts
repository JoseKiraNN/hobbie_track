import type { DatabaseSync } from 'node:sqlite';
import { integer, text, transaction } from './sqlite.ts';
import type { Row } from './sqlite.ts';

export const maxBookPages = 100_000;
export const maxSharedTarget = 9_999;
export const sharedGoalCadences = { monthly: 'Cada mes', yearly: 'Todo el año' } as const;
export type SharedGoalCadence = keyof typeof sharedGoalCadences;
export const readingStatuses = { 'not-started': 'Sin empezar', reading: 'Leyendo', completed: 'Completado' } as const;
export type ReadingStatus = keyof typeof readingStatuses;

export function isReadingStatus(value: string): value is ReadingStatus {
  return Object.hasOwn(readingStatuses, value);
}

export function isSharedGoalCadence(value: string): value is SharedGoalCadence {
  return Object.hasOwn(sharedGoalCadences, value);
}

export interface BookCover {
  type: 'image/jpeg' | 'image/png' | 'image/webp';
  bytes: Uint8Array;
}

export interface BookProposal {
  title: string;
  author: string;
  description: string;
  pages: number;
  suggestedMonth: string;
  cover: BookCover | null;
}

export interface ClubBook extends Omit<BookProposal, 'cover'> {
  id: number;
  proposedBy: string;
  hasCover: boolean;
  startsOn: string | null;
  dueOn: string | null;
  closedOn: string | null;
  completedCount: number;
  voteCount: number;
  averageRating: number | null;
}

export interface ReadingProgress {
  userId: number;
  username: string;
  status: ReadingStatus;
  page: number;
  completedOn: string | null;
}

interface BookComment {
  id: number;
  username: string;
  chapter: string | null;
  body: string | null;
  spoiler: boolean;
  postedOn: string;
}

interface BookRating {
  userId: number;
  username: string;
  rating: number;
}

interface SharedGoal {
  year: number;
  cadence: SharedGoalCadence;
  target: number;
}

export const bookClubSchema = `
  CREATE TABLE club_books (
    id INTEGER PRIMARY KEY,
    group_id INTEGER NOT NULL REFERENCES friend_groups(id) ON DELETE CASCADE,
    proposed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    author TEXT NOT NULL,
    description TEXT NOT NULL,
    pages INTEGER NOT NULL CHECK (pages BETWEEN 1 AND ${maxBookPages}),
    suggested_month TEXT NOT NULL,
    cover_type TEXT,
    cover BLOB,
    starts_on TEXT,
    due_on TEXT,
    closed_on TEXT,
    CHECK ((cover_type IS NULL AND cover IS NULL) OR
      (cover_type IS NOT NULL AND cover_type IN ('image/jpeg', 'image/png', 'image/webp') AND cover IS NOT NULL)),
    CHECK ((starts_on IS NULL AND due_on IS NULL AND closed_on IS NULL) OR
      (starts_on IS NOT NULL AND due_on IS NOT NULL AND due_on >= starts_on))
  ) STRICT;

  CREATE INDEX club_books_group ON club_books(group_id, suggested_month);
  CREATE UNIQUE INDEX club_one_active_book ON club_books(group_id) WHERE starts_on IS NOT NULL AND closed_on IS NULL;

  CREATE TABLE club_progress (
    book_id INTEGER NOT NULL REFERENCES club_books(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('not-started', 'reading', 'completed')),
    page INTEGER NOT NULL CHECK (page BETWEEN 0 AND ${maxBookPages}),
    completed_on TEXT,
    PRIMARY KEY (book_id, user_id),
    CHECK ((status = 'completed') = (completed_on IS NOT NULL)),
    CHECK (status <> 'not-started' OR page = 0)
  ) STRICT;

  CREATE INDEX club_progress_reader ON club_progress(user_id, completed_on);

  CREATE TABLE club_progress_days (
    book_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    day TEXT NOT NULL,
    page INTEGER NOT NULL CHECK (page BETWEEN 0 AND ${maxBookPages}),
    PRIMARY KEY (book_id, user_id, day),
    FOREIGN KEY (book_id, user_id) REFERENCES club_progress(book_id, user_id) ON DELETE CASCADE
  ) STRICT;
`;

export const bookClubSocialSchema = `
  CREATE TABLE club_votes (
    book_id INTEGER NOT NULL REFERENCES club_books(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (book_id, user_id)
  ) STRICT;

  CREATE TABLE club_comments (
    id INTEGER PRIMARY KEY,
    book_id INTEGER NOT NULL REFERENCES club_books(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chapter TEXT,
    body TEXT NOT NULL,
    spoiler INTEGER NOT NULL CHECK (spoiler IN (0, 1)),
    posted_on TEXT NOT NULL
  ) STRICT;

  CREATE INDEX club_comments_book ON club_comments(book_id, id);

  CREATE TABLE club_ratings (
    book_id INTEGER NOT NULL REFERENCES club_books(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    PRIMARY KEY (book_id, user_id)
  ) STRICT;
`;

export const bookClubGoalsSchema = `
  CREATE TABLE club_goals (
    group_id INTEGER NOT NULL REFERENCES friend_groups(id) ON DELETE CASCADE,
    year INTEGER NOT NULL CHECK (year BETWEEN 1000 AND 9999),
    cadence TEXT NOT NULL CHECK (cadence IN ('monthly', 'yearly')),
    target INTEGER NOT NULL CHECK (target BETWEEN 1 AND ${maxSharedTarget}),
    PRIMARY KEY (group_id, year, cadence)
  ) STRICT;
`;

const bookColumns = `
  b.id, b.title, b.author, b.description, b.pages, b.suggested_month, b.starts_on, b.due_on, b.closed_on,
  b.cover_type IS NOT NULL AS has_cover, COALESCE(u.username, 'Cuenta eliminada') AS proposed_by_name,
  (SELECT COUNT(*) FROM club_progress p WHERE p.book_id = b.id AND p.completed_on IS NOT NULL) AS completed_count,
  (SELECT COUNT(*) FROM club_votes v WHERE v.book_id = b.id) AS vote_count,
  (SELECT AVG(r.rating) FROM club_ratings r WHERE r.book_id = b.id) AS average_rating
`;

function averageRating(row: Row): number | null {
  const value = row.average_rating;
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Invalid average rating');
  return value;
}

function book(row: Row): ClubBook {
  return {
    id: integer(row, 'id'), title: text(row, 'title'), author: text(row, 'author'), description: text(row, 'description'),
    pages: integer(row, 'pages'), suggestedMonth: text(row, 'suggested_month'), proposedBy: text(row, 'proposed_by_name'),
    hasCover: integer(row, 'has_cover') === 1, completedCount: integer(row, 'completed_count'),
    voteCount: integer(row, 'vote_count'), averageRating: averageRating(row),
    startsOn: row.starts_on === null ? null : text(row, 'starts_on'),
    dueOn: row.due_on === null ? null : text(row, 'due_on'),
    closedOn: row.closed_on === null ? null : text(row, 'closed_on'),
  };
}

export class BookClubStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  activeBook(groupId: number): ClubBook | undefined {
    const row = this.#db.prepare(`
      SELECT ${bookColumns} FROM club_books b LEFT JOIN users u ON u.id = b.proposed_by
      WHERE b.group_id = ? AND b.starts_on IS NOT NULL AND b.closed_on IS NULL
    `).get(groupId);
    return row && book(row);
  }

  proposals(groupId: number, userId: number): Array<ClubBook & { voted: boolean }> {
    return this.#db.prepare(`
      SELECT ${bookColumns}, EXISTS (SELECT 1 FROM club_votes v WHERE v.book_id = b.id AND v.user_id = ?) AS voted
      FROM club_books b LEFT JOIN users u ON u.id = b.proposed_by
      WHERE b.group_id = ? AND b.starts_on IS NULL ORDER BY b.suggested_month, vote_count DESC, b.id
    `).all(userId, groupId).map((row) => ({ ...book(row), voted: integer(row, 'voted') === 1 }));
  }

  history(groupId: number): ClubBook[] {
    return this.#db.prepare(`
      SELECT ${bookColumns} FROM club_books b LEFT JOIN users u ON u.id = b.proposed_by
      WHERE b.group_id = ? AND b.closed_on IS NOT NULL ORDER BY b.closed_on DESC, b.id DESC
    `).all(groupId).map(book);
  }

  bookFor(groupId: number, id: number): ClubBook | undefined {
    const row = this.#db.prepare(`
      SELECT ${bookColumns} FROM club_books b LEFT JOIN users u ON u.id = b.proposed_by
      WHERE b.group_id = ? AND b.id = ?
    `).get(groupId, id);
    return row && book(row);
  }

  coverFor(groupId: number, id: number): BookCover | undefined {
    const row = this.#db.prepare('SELECT cover_type, cover FROM club_books WHERE group_id = ? AND id = ? AND cover IS NOT NULL')
      .get(groupId, id);
    if (!row) return undefined;
    const type = text(row, 'cover_type');
    const bytes = row.cover;
    if (!(bytes instanceof Uint8Array) || (type !== 'image/jpeg' && type !== 'image/png' && type !== 'image/webp')) {
      throw new Error('Invalid stored book cover');
    }
    return { type, bytes };
  }

  propose(groupId: number, userId: number, proposal: BookProposal): void {
    this.#db.prepare(`
      INSERT INTO club_books (group_id, proposed_by, title, author, description, pages, suggested_month, cover_type, cover)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      groupId, userId, proposal.title, proposal.author, proposal.description, proposal.pages, proposal.suggestedMonth,
      proposal.cover?.type ?? null, proposal.cover?.bytes ?? null,
    );
  }

  select(groupId: number, id: number, startsOn: string, dueOn: string): boolean {
    return this.#db.prepare(`
      UPDATE club_books SET starts_on = ?, due_on = ?
      WHERE group_id = ? AND id = ? AND starts_on IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM club_books WHERE group_id = ? AND starts_on IS NOT NULL AND closed_on IS NULL
        )
    `).run(startsOn, dueOn, groupId, id, groupId).changes !== 0;
  }

  close(groupId: number, id: number, day: string): boolean {
    return this.#db.prepare(`
      UPDATE club_books SET closed_on = ?
      WHERE group_id = ? AND id = ? AND starts_on IS NOT NULL AND closed_on IS NULL
    `).run(day, groupId, id).changes !== 0;
  }

  vote(groupId: number, id: number, userId: number): boolean {
    return transaction(this.#db, () => {
      const option = this.#db.prepare('SELECT suggested_month FROM club_books WHERE group_id = ? AND id = ? AND starts_on IS NULL')
        .get(groupId, id);
      if (!option) return false;
      this.#db.prepare(`
        DELETE FROM club_votes WHERE user_id = ? AND book_id IN (
          SELECT id FROM club_books WHERE group_id = ? AND suggested_month = ? AND starts_on IS NULL AND id <> ?
        )
      `).run(userId, groupId, text(option, 'suggested_month'), id);
      this.#db.prepare('INSERT INTO club_votes (book_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(id, userId);
      return true;
    });
  }

  progressFor(groupId: number, id: number): ReadingProgress[] {
    return this.#db.prepare(`
      SELECT p.user_id, u.username, p.status, p.page, p.completed_on FROM club_progress p
      JOIN club_books b ON b.id = p.book_id JOIN users u ON u.id = p.user_id
      WHERE b.group_id = ? AND b.id = ? ORDER BY u.username
    `).all(groupId, id).map((row) => {
      const status = text(row, 'status');
      if (!isReadingStatus(status)) throw new Error('Invalid stored reading status');
      return {
        userId: integer(row, 'user_id'), username: text(row, 'username'), status, page: integer(row, 'page'),
        completedOn: row.completed_on === null ? null : text(row, 'completed_on'),
      };
    });
  }

  setProgress(groupId: number, id: number, userId: number, status: ReadingStatus, page: number, day: string): boolean {
    return transaction(this.#db, () => {
      const result = this.#db.prepare(`
        INSERT INTO club_progress (book_id, user_id, status, page, completed_on)
        SELECT id, ?, ?, ?, ? FROM club_books
        WHERE group_id = ? AND id = ? AND starts_on <= ? AND closed_on IS NULL
          AND CASE WHEN ? = 'completed' THEN ? = pages ELSE ? < pages END
        ON CONFLICT (book_id, user_id) DO UPDATE SET status = excluded.status, page = excluded.page,
          completed_on = CASE WHEN excluded.status = 'completed'
            THEN COALESCE(club_progress.completed_on, excluded.completed_on) END
      `).run(userId, status, page, status === 'completed' ? day : null, groupId, id, day, status, page, page);
      if (result.changes === 0) return false;
      this.#db.prepare(`
        INSERT INTO club_progress_days (book_id, user_id, day, page) VALUES (?, ?, ?, ?)
        ON CONFLICT (book_id, user_id, day) DO UPDATE SET page = excluded.page
      `).run(id, userId, day, page);
      return true;
    });
  }

  commentsFor(groupId: number, id: number, revealId: number | null): BookComment[] {
    return this.#db.prepare(`
      SELECT c.id, u.username, c.spoiler, c.posted_on,
        CASE WHEN c.spoiler = 0 OR c.id = ? THEN c.chapter END AS chapter,
        CASE WHEN c.spoiler = 0 OR c.id = ? THEN c.body END AS body
      FROM club_comments c JOIN club_books b ON b.id = c.book_id JOIN users u ON u.id = c.user_id
      WHERE b.group_id = ? AND b.id = ? ORDER BY c.id DESC
    `).all(revealId, revealId, groupId, id).map((row) => ({
      id: integer(row, 'id'), username: text(row, 'username'), spoiler: integer(row, 'spoiler') === 1,
      postedOn: text(row, 'posted_on'), chapter: row.chapter === null ? null : text(row, 'chapter'),
      body: row.body === null ? null : text(row, 'body'),
    }));
  }

  comment(
    groupId: number, id: number, userId: number, post: { chapter: string | null; body: string; spoiler: boolean; day: string },
  ): number | null {
    const row = this.#db.prepare(`
      INSERT INTO club_comments (book_id, user_id, chapter, body, spoiler, posted_on)
      SELECT id, ?, ?, ?, ?, ? FROM club_books WHERE group_id = ? AND id = ? AND starts_on IS NOT NULL
      RETURNING id
    `).get(userId, post.chapter, post.body, Number(post.spoiler), post.day, groupId, id);
    return row ? integer(row, 'id') : null;
  }

  ratingsFor(groupId: number, id: number): BookRating[] {
    return this.#db.prepare(`
      SELECT r.user_id, u.username, r.rating FROM club_ratings r
      JOIN club_books b ON b.id = r.book_id JOIN users u ON u.id = r.user_id
      WHERE b.group_id = ? AND b.id = ? ORDER BY u.username
    `).all(groupId, id).map((row) => ({
      userId: integer(row, 'user_id'), username: text(row, 'username'), rating: integer(row, 'rating'),
    }));
  }

  rate(groupId: number, id: number, userId: number, rating: number): boolean {
    return this.#db.prepare(`
      INSERT INTO club_ratings (book_id, user_id, rating)
      SELECT id, ?, ? FROM club_books WHERE group_id = ? AND id = ? AND starts_on IS NOT NULL
      ON CONFLICT (book_id, user_id) DO UPDATE SET rating = excluded.rating
    `).run(userId, rating, groupId, id).changes !== 0;
  }

  goalsFor(groupId: number): SharedGoal[] {
    return this.#db.prepare(`
      SELECT year, cadence, target FROM club_goals WHERE group_id = ? ORDER BY year DESC, cadence
    `).all(groupId).map((row) => {
      const cadence = text(row, 'cadence');
      if (!isSharedGoalCadence(cadence)) throw new Error('Invalid stored shared goal cadence');
      return { year: integer(row, 'year'), cadence, target: integer(row, 'target') };
    });
  }

  saveGoal(groupId: number, { year, cadence, target }: SharedGoal): void {
    if (target === 0) {
      this.#db.prepare('DELETE FROM club_goals WHERE group_id = ? AND year = ? AND cadence = ?').run(groupId, year, cadence);
    } else {
      this.#db.prepare(`
        INSERT INTO club_goals (group_id, year, cadence, target) VALUES (?, ?, ?, ?)
        ON CONFLICT (group_id, year, cadence) DO UPDATE SET target = excluded.target
      `).run(groupId, year, cadence, target);
    }
  }

  completedReadsByMonth(groupId: number): Array<{ month: string; books: number }> {
    return this.#db.prepare(`
      SELECT substr(b.closed_on, 1, 7) AS month, COUNT(*) AS books FROM club_books b
      WHERE b.group_id = ? AND b.closed_on IS NOT NULL
        AND EXISTS (SELECT 1 FROM club_progress p WHERE p.book_id = b.id AND p.completed_on IS NOT NULL)
      GROUP BY month
    `).all(groupId).map((row) => ({ month: text(row, 'month'), books: integer(row, 'books') }));
  }

  readingStats(groupId: number, userId: number, year: string, today: string) {
    const personal = this.#db.prepare(`
      SELECT COUNT(CASE WHEN p.completed_on BETWEEN ? AND ? THEN 1 END) AS books, COALESCE(SUM(p.page), 0) AS pages,
        (SELECT AVG(r.rating) FROM club_ratings r JOIN club_books b ON b.id = r.book_id
          WHERE b.group_id = ? AND r.user_id = ?) AS average_rating
      FROM club_progress p JOIN club_books b ON b.id = p.book_id
      WHERE b.group_id = ? AND p.user_id = ?
    `).get(`${year}-01-01`, `${year}-12-31`, groupId, userId, groupId, userId);
    const club = this.#db.prepare(`
      SELECT COALESCE(SUM(p.page), 0) AS pages,
        (SELECT AVG(r.rating) FROM club_ratings r JOIN club_books b ON b.id = r.book_id
          WHERE b.group_id = ?) AS average_rating
      FROM club_progress p JOIN club_books b ON b.id = p.book_id WHERE b.group_id = ?
    `).get(groupId, groupId);
    if (!personal || !club) throw new Error('Reading statistics query returned no totals');
    const popular = this.#db.prepare(`
      SELECT b.id, b.title, AVG(r.rating) AS average_rating
      FROM club_ratings r JOIN club_books b ON b.id = r.book_id WHERE b.group_id = ?
      GROUP BY b.id ORDER BY average_rating DESC, COUNT(*) DESC, b.id LIMIT 1
    `).get(groupId);
    return {
      personal: { books: integer(personal, 'books'), pages: integer(personal, 'pages'), averageRating: averageRating(personal) },
      club: {
        books: this.completedReadsByMonth(groupId).reduce((total, row) => total + row.books, 0),
        pages: integer(club, 'pages'), averageRating: averageRating(club),
        popular: popular ? { id: integer(popular, 'id'), title: text(popular, 'title') } : null,
      },
      timeline: this.#pagesOverTime(groupId, userId, year, today),
    };
  }

  #pagesOverTime(groupId: number, userId: number, year: string, today: string): Array<{ month: string; pages: number }> {
    const yearEnd = `${year}-12-31`;
    const through = today < yearEnd ? today : yearEnd;
    if (through < `${year}-01-01`) return [];
    // Use daily net changes, so corrections and repeated saves never inflate the timeline.
    const changes = this.#db.prepare(`
      WITH daily AS (
        SELECT d.day, d.page - LAG(d.page, 1, 0) OVER (PARTITION BY d.book_id ORDER BY d.day) AS change
        FROM club_progress_days d JOIN club_books b ON b.id = d.book_id
        WHERE b.group_id = ? AND d.user_id = ? AND d.day <= ?
      )
      SELECT substr(day, 1, 7) AS month, SUM(change) AS pages FROM daily GROUP BY month
    `).all(groupId, userId, through);
    let pages = 0;
    const monthly = new Map<string, number>();
    for (const row of changes) {
      const month = text(row, 'month');
      const change = integer(row, 'pages');
      if (month < `${year}-01`) pages += change;
      else monthly.set(month, change);
    }
    return Array.from({ length: Number(through.slice(5, 7)) }, (_, index) => {
      const month = `${year}-${String(index + 1).padStart(2, '0')}`;
      pages += monthly.get(month) ?? 0;
      return { month, pages };
    });
  }
}
