// Explicit sync-only entry for the release session.
import { delivery } from './delivery.mjs'

console.log('已同步 main', await delivery().syncMain())
