export class SessionStoreError extends Error {
  constructor(public readonly reason: 'busy' | 'unavailable') {
    super('No se pudo completar la operación de almacenamiento de sesiones.');
    this.name = 'SessionStoreError';
  }
}
