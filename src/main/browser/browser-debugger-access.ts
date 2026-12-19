// Native operations are short. A task can hold the debugger until its grant ends.
// Never use isAttached() alone as proof that an attached client belongs to Studio.
const operations = new WeakMap<object, Promise<unknown>>()
const owners = new WeakMap<object, () => boolean>()

export function registerViewDebugger(client: object, current: () => boolean): () => void {
  owners.set(client, current)
  return () => {
    if (owners.get(client) === current) owners.delete(client)
  }
}

export function canBorrowViewDebugger(client: object): boolean {
  return owners.get(client)?.() === true
}

export function serializeDebuggerAccess<T>(client: object, work: () => Promise<T>): Promise<T> {
  const previous = operations.get(client)
  const current = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(work)
  operations.set(client, current)
  const cleanup = () => {
    if (operations.get(client) === current) operations.delete(client)
  }
  void current.then(cleanup, cleanup)
  return current
}

export function pendingDebuggerAccess(client: object): Promise<unknown> | undefined {
  return operations.get(client)
}
