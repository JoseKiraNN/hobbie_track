import express from 'express';
import { isReadingStatus, isSharedGoalCadence, maxBookPages, maxSharedTarget, readingStatuses, sharedGoalCadences } from './book-club-store.ts';
import type { BookCover, ClubBook } from './book-club-store.ts';
import { field, formValue, idParam, problem, wholeNumber, withUser, yearPattern } from './http.ts';
import type { AppRequest, AppResponse } from './http.ts';
import { clubGoalUnit } from './store.ts';
import type { FriendGroup, Store, User } from './store.ts';
import { dateLabel, isCalendarDay } from './tracking.ts';

export const bookClubPath = '/club-de-lectura';
export const clubGoalPreset = 'lectura-club';

const defaultReadingYear = 2027;
const maxCoverBytes = 512 * 1024;
const maxBookName = 120;
const maxDescription = 2_000;
const maxComment = 2_000;
const maxChapter = 80;
const bookHref = (id: number) => `${bookClubPath}/libros/${id}`;
const monthFormatter = new Intl.DateTimeFormat('es', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthLabel = (month: string) => monthFormatter.format(new Date(`${month}-01T00:00:00Z`));
const ratingFormatter = new Intl.NumberFormat('es', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const ratingLabel = (rating: number) => ratingFormatter.format(rating);

interface ProposalDraft {
  title: string;
  author: string;
  description: string;
  pages: string;
  suggestedMonth: string;
}

function coverMediaType(bytes: Buffer): BookCover['type'] | undefined {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return undefined;
}

export function createBookClubRouter(store: Store, today: () => string) {
  const router = express.Router();
  const club = store.bookClub;
  const view = { bookClubSection: true, bookClubPath, bookHref, dateLabel, monthLabel, ratingLabel, readingStatuses };

  function withGroup(handler: (req: AppRequest, res: AppResponse, user: User, group: FriendGroup) => void | Promise<void>) {
    return withUser((req, res, user) => {
      const group = store.groupFor(user.id);
      if (!group) {
        problem(res, 404, 'Primero necesitas unirte a un grupo.', '/grupo');
        return;
      }
      return handler(req, res, user, group);
    });
  }

  function withBook(handler: (req: AppRequest, res: AppResponse, user: User, group: FriendGroup, book: ClubBook) => void) {
    return withGroup((req, res, user, group) => {
      const id = idParam(req.params.id);
      const book = id === null ? undefined : club.bookFor(group.id, id);
      if (!book) {
        problem(res, 404, 'No encontramos ese libro.', bookClubPath);
        return;
      }
      handler(req, res, user, group, book);
    });
  }

  function dashboard(res: AppResponse, user: User, group: FriendGroup | undefined, draft?: ProposalDraft, error?: string): void {
    const day = today();
    const year = Math.max(defaultReadingYear, Number(day.slice(0, 4)));
    const current = group ? club.activeBook(group.id) : undefined;
    const participants = group && current ? club.progressFor(group.id, current.id) : [];
    const overall = current && participants.length
      ? Math.round(100 * participants.reduce((pages, reader) => pages + reader.page, 0) / (current.pages * participants.length))
      : 0;
    const goals = group ? club.goalsFor(group.id) : [];
    const completed = group && goals.length ? club.completedReadsByMonth(group.id) : [];
    const sharedGoals = goals.map((goal) => {
      const currentMonth = day.slice(0, 7);
      const firstMonth = `${goal.year}-01`;
      const lastMonth = `${goal.year}-12`;
      const month = currentMonth < firstMonth ? firstMonth : currentMonth > lastMonth ? lastMonth : currentMonth;
      const monthly = goal.cadence === 'monthly';
      const dueOn = monthly ? new Date(Date.UTC(goal.year, Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10) : `${goal.year}-12-31`;
      const amount = completed.reduce((total, entry) => total + (
        (monthly ? entry.month === month : entry.month.slice(0, 4) === String(goal.year)) ? entry.books : 0
      ), 0);
      return {
        ...goal, kind: 'numeric', unit: clubGoalUnit, amount, dueOn,
        title: monthly ? `Libros al mes · ${monthLabel(month)}` : `Libros al año · ${goal.year}`,
      };
    });
    const deadlines = sharedGoals.filter((goal) => goal.amount < goal.target && goal.dueOn >= day)
      .map(({ title, dueOn }) => ({ title, dueOn, href: '#metas-compartidas' }));
    if (current?.dueOn && current.dueOn >= day) {
      deadlines.push({ title: current.title, dueOn: current.dueOn, href: '#lectura-actual' });
    }
    deadlines.sort((left, right) => left.dueOn.localeCompare(right.dueOn));
    res.status(error ? 400 : 200).render('book-club', {
      ...view, title: 'Club de lectura', group, day, current, participants, overall,
      myProgress: participants.find((reader) => reader.userId === user.id),
      proposals: group ? club.proposals(group.id, user.id) : [],
      history: group ? club.history(group.id) : [],
      draft: draft ?? { title: '', author: '', description: '', pages: '', suggestedMonth: day.slice(0, 7) },
      error, maxBookPages, maxBookName, maxDescription, maxCoverKb: maxCoverBytes / 1024,
      sharedGoals, deadlines, year, sharedGoalCadences, maxSharedTarget,
      personalGoalHref: `/metas/nueva?plantilla=${clubGoalPreset}&anio=${year}`,
    });
  }

  router.get('/', withUser((_req, res, user) => dashboard(res, user, store.groupFor(user.id))));

  router.get('/estadisticas', withGroup((req, res, user, group) => {
    const day = today();
    const year = req.query.anio ?? String(defaultReadingYear);
    if (typeof year !== 'string' || !yearPattern.test(year)) {
      problem(res, 400, 'Elige un año de cuatro cifras.', `${bookClubPath}/estadisticas`);
      return;
    }
    const stats = club.readingStats(group.id, user.id, year, day);
    const chartMax = Math.max(1, ...stats.timeline.map((month) => month.pages));
    res.render('club-stats', { ...view, title: 'Estadísticas de lectura', year, day, stats, chartMax });
  }));

  router.post('/metas', withGroup((req, res, _user, group) => {
    const back = `${bookClubPath}#metas-compartidas`;
    if (!group.isOwner) {
      problem(res, 403, 'Solo quien creó el grupo puede configurar metas compartidas.', back);
      return;
    }
    const year = field(req.body, 'year');
    const cadence = field(req.body, 'cadence');
    const target = wholeNumber(field(req.body, 'target'));
    if (!yearPattern.test(year) || !isSharedGoalCadence(cadence) || target === null || target > maxSharedTarget) {
      problem(res, 400, `Elige el año, la frecuencia y una cantidad entre 0 y ${maxSharedTarget}.`, back);
      return;
    }
    club.saveGoal(group.id, { year: Number(year), cadence, target });
    res.redirect(303, back);
  }));

  router.post('/propuestas',
    express.raw({ type: 'multipart/form-data', limit: maxCoverBytes + 32 * 1024, inflate: false }),
    withGroup(async (req, res, user, group) => {
      let body = req.body;
      if (req.is('multipart/form-data')) {
        const contentType = req.get('content-type');
        if (!Buffer.isBuffer(body) || !contentType) {
          problem(res, 400, 'No se pudo leer la propuesta.', `${bookClubPath}#proponer`);
          return;
        }
        try {
          const form = await new Response(new Uint8Array(body), { headers: { 'content-type': contentType } }).formData();
          body = Object.fromEntries(form);
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
          problem(res, 400, 'No se pudo leer el formulario de la propuesta.', `${bookClubPath}#proponer`);
          return;
        }
      }
      const draft: ProposalDraft = {
        title: field(body, 'title').trim(), author: field(body, 'author').trim(), description: field(body, 'description').trim(),
        pages: field(body, 'pages'), suggestedMonth: field(body, 'suggestedMonth'),
      };
      const pages = wholeNumber(draft.pages);
      if (!draft.title || draft.title.length > maxBookName || !draft.author || draft.author.length > maxBookName
        || !draft.description || draft.description.length > maxDescription
        || pages === null || pages < 1 || pages > maxBookPages || !isCalendarDay(`${draft.suggestedMonth}-01`)) {
        dashboard(res, user, group, draft, 'Revisa el título, el autor, la descripción, el número de páginas y el mes sugerido.');
        return;
      }

      const uploaded = formValue(body, 'cover');
      let cover: BookCover | null = null;
      if (uploaded instanceof File && (uploaded.size || uploaded.name)) {
        if (uploaded.size > maxCoverBytes) {
          dashboard(res, user, group, draft, `La portada no puede superar ${maxCoverBytes / 1024} KB.`);
          return;
        }
        const bytes = Buffer.from(await uploaded.arrayBuffer());
        const type = coverMediaType(bytes);
        if (!type) {
          dashboard(res, user, group, draft, 'Elige una portada JPG, PNG o WebP válida.');
          return;
        }
        cover = { type, bytes };
      } else if (uploaded !== undefined && uploaded !== '' && !(uploaded instanceof File)) {
        dashboard(res, user, group, draft, 'La portada debe ser un archivo de imagen.');
        return;
      }
      club.propose(group.id, user.id, { ...draft, pages, cover });
      res.redirect(303, `${bookClubPath}#propuestas`);
    }),
  );

  router.get('/libros/:id/portada', withGroup((req, res, _user, group) => {
    const id = idParam(req.params.id);
    const cover = id === null ? undefined : club.coverFor(group.id, id);
    if (!cover) {
      problem(res, 404, 'No encontramos esa portada.', bookClubPath);
      return;
    }
    res.type(cover.type).send(Buffer.from(cover.bytes));
  }));

  router.get('/libros/:id', withBook((req, res, user, group, book) => {
    const reveal = idParam(req.query.spoiler);
    const comments = book.startsOn ? club.commentsFor(group.id, book.id, reveal) : [];
    if (req.query.spoiler !== undefined && !comments.some((comment) => comment.id === reveal && comment.spoiler)) {
      problem(res, 404, 'No encontramos ese spoiler en este libro.', bookHref(book.id));
      return;
    }
    const ratings = book.startsOn ? club.ratingsFor(group.id, book.id) : [];
    res.render('club-book', {
      ...view, title: book.title, book, participants: club.progressFor(group.id, book.id), comments, ratings,
      myRating: ratings.find((rating) => rating.userId === user.id)?.rating,
      maxChapter, maxComment,
    });
  }));

  router.post('/libros/:id/votar', withBook((_req, res, user, group, book) => {
    const back = `${bookClubPath}#propuestas`;
    if (!club.vote(group.id, book.id, user.id)) {
      problem(res, 409, 'Solo puedes votar por una propuesta que aún no se ha elegido.', back);
      return;
    }
    res.redirect(303, back);
  }));

  router.post('/libros/:id/comentarios', withBook((req, res, user, group, book) => {
    const href = bookHref(book.id);
    const chapter = field(req.body, 'chapter').trim();
    const body = field(req.body, 'body').trim();
    const spoiler = formValue(req.body, 'spoiler');
    if (!body || body.length > maxComment || chapter.length > maxChapter || (spoiler !== undefined && spoiler !== '1')) {
      problem(res, 400, `Escribe un comentario de hasta ${maxComment} caracteres y, si quieres, un capítulo.`, `${href}#comentarios`);
      return;
    }
    const id = club.comment(group.id, book.id, user.id, { chapter: chapter || null, body, spoiler: spoiler === '1', day: today() });
    if (id === null) {
      problem(res, 409, 'La conversación se abre cuando el club elige el libro.', href);
      return;
    }
    res.redirect(303, `${href}#comentario-${id}`);
  }));

  router.post('/libros/:id/valoracion', withBook((req, res, user, group, book) => {
    const href = bookHref(book.id);
    const rating = wholeNumber(field(req.body, 'rating'));
    if (rating === null || rating < 1 || rating > 5) {
      problem(res, 400, 'Elige una valoración de 1 a 5 estrellas.', `${href}#valoraciones`);
      return;
    }
    if (!club.rate(group.id, book.id, user.id, rating)) {
      problem(res, 409, 'Podrás valorar el libro cuando el club lo elija.', href);
      return;
    }
    res.redirect(303, `${href}#valoraciones`);
  }));

  router.post('/libros/:id/seleccionar', withBook((req, res, _user, group, book) => {
    if (!group.isOwner) {
      problem(res, 403, 'Solo quien creó el grupo puede elegir la próxima lectura.', bookClubPath);
      return;
    }
    const startsOn = field(req.body, 'startsOn');
    const dueOn = field(req.body, 'dueOn');
    if (!isCalendarDay(startsOn) || !isCalendarDay(dueOn) || dueOn < startsOn) {
      problem(res, 400, 'Elige una fecha de inicio y un plazo igual o posterior.', `${bookClubPath}#propuestas`);
      return;
    }
    if (!club.select(group.id, book.id, startsOn, dueOn)) {
      problem(res, 409, 'El libro ya se eligió o el club tiene una lectura abierta.', bookClubPath);
      return;
    }
    res.redirect(303, `${bookClubPath}#lectura-actual`);
  }));

  router.post('/libros/:id/cerrar', withBook((_req, res, _user, group, book) => {
    if (!group.isOwner) {
      problem(res, 403, 'Solo quien creó el grupo puede cerrar la lectura.', bookClubPath);
      return;
    }
    if (!club.close(group.id, book.id, today())) {
      problem(res, 409, 'El libro no es la lectura abierta del club.', bookClubPath);
      return;
    }
    res.redirect(303, bookHref(book.id));
  }));

  router.post('/libros/:id/progreso', withBook((req, res, user, group, book) => {
    const back = `${bookClubPath}#mi-lectura`;
    const day = today();
    if (!book.startsOn || book.startsOn > day || book.closedOn) {
      problem(res, 409, 'Solo puedes registrar avance en una lectura iniciada y abierta.', bookClubPath);
      return;
    }
    const status = field(req.body, 'status');
    const page = wholeNumber(field(req.body, 'page'));
    if (!isReadingStatus(status) || page === null || page > book.pages) {
      problem(res, 400, `Elige un estado y escribe una página entre 0 y ${book.pages}.`, back);
      return;
    }
    const nextStatus = status === 'reading' && page === book.pages ? 'completed' : status;
    const nextPage = nextStatus === 'completed' ? book.pages : nextStatus === 'not-started' ? 0 : page;
    if (!club.setProgress(group.id, book.id, user.id, nextStatus, nextPage, day)) {
      problem(res, 409, 'La lectura cambió. Abre de nuevo el club antes de registrar tu avance.', bookClubPath);
      return;
    }
    res.redirect(303, back);
  }));

  return router;
}
