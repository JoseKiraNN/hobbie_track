import type { Request, Response } from 'express';
import type { User } from './store.ts';

export type AppRequest = Request<Request['params'], unknown, unknown>;
export type AppResponse = Response<unknown, { user: User | null }>;

export const yearPattern = /^[1-9]\d{3}$/;

export function formValue(body: unknown, name: string): unknown {
  return body && typeof body === 'object' && Object.hasOwn(body, name)
    ? (body as Record<string, unknown>)[name]
    : undefined;
}

export function field(body: unknown, name: string): string {
  const value = formValue(body, name);
  return typeof value === 'string' ? value : '';
}

export function idParam(value: unknown): number | null {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

export function wholeNumber(value: string): number | null {
  return /^\d{1,9}$/.test(value) ? Number(value) : null;
}

export function withUser(handler: (req: AppRequest, res: AppResponse, user: User) => void | Promise<void>) {
  return (req: AppRequest, res: AppResponse): void | Promise<void> => {
    const user = res.locals.user;
    if (!user) {
      res.redirect(303, '/entrar');
      return;
    }
    return handler(req, res, user);
  };
}

export function problem(res: Response, status: number, message: string, back = '/'): void {
  res.status(status).render('error', { title: 'No se pudo completar', message, back });
}
