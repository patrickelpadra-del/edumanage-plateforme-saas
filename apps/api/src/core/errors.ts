export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (message: string, details?: unknown) => new AppError(400, 'requete_invalide', message, details);
export const unauthorized = (message = 'Veuillez vous connecter.') => new AppError(401, 'non_connecte', message);
export const forbidden = (message = "Vous n'avez pas accès à cette ressource.") => new AppError(403, 'acces_refuse', message);
export const notFound = (message = 'Élément introuvable.') => new AppError(404, 'introuvable', message);
export const conflict = (message: string, details?: unknown, code = 'conflit') => new AppError(409, code, message, details);
