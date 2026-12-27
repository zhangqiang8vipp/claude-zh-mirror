import { EventEmitter } from 'node:events'

/** In-process pub/sub for per-session SSE streams. */
export class SessionEventBus {
  constructor() {
    this.emitter = new EventEmitter()
    this.emitter.setMaxListeners(200)
    this.recent = new Map()
    this.nextId = 1
  }

  publish(sessionId, event) {
    const envelope = {
      id: this.nextId++,
      sessionId,
      ts: Date.now(),
      ...event,
    }
    if (sessionId) {
      const list = this.recent.get(sessionId) ?? []
      list.push(envelope)
      if (list.length > 200) list.splice(0, list.length - 200)
      this.recent.set(sessionId, list)
    }
    this.emitter.emit(sessionId || '*', envelope)
    this.emitter.emit('*', envelope)
    return envelope
  }

  subscribe(sessionId, listener) {
    this.emitter.on(sessionId, listener)
    return () => this.emitter.off(sessionId, listener)
  }

  eventsAfter(sessionId, lastId = 0) {
    const list = this.recent.get(sessionId) ?? []
    return list.filter((event) => event.id > lastId)
  }

  /**
   * True when every event strictly after `lastId` for this session is still retained in the ring
   * buffer, allowing an incremental SSE replay instead of resending a full session snapshot.
   */
  canReplayFrom(sessionId, lastId = 0) {
    const id = Number(lastId) || 0
    if (id <= 0 || id >= this.nextId) return false
    const list = this.recent.get(sessionId)
    if (!list || list.length === 0) return false
    return id >= list[0].id - 1 && id <= list[list.length - 1].id
  }

  clear(sessionId) {
    if (sessionId) this.recent.delete(sessionId)
  }
}