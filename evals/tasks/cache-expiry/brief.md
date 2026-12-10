Cache exchange rates

`convert` asks the rate provider for every conversion, which is slow and costs money per request. Add a cache.

- Create `src/cache.js` exporting a class `ExpiringCache`. Its constructor takes `{ maxEntries, maxAgeMs, now }`, where `now` is an optional function returning the current time in milliseconds.
- `get(key)` returns the value, or `undefined` if there is none or it is `maxAgeMs` old or older. `set(key, value)` stores a value and restarts its age. `size` is the number of entries that have not expired.
- When a new key would exceed `maxEntries`, the entry that was used least recently is dropped. Both `get` and `set` count as use. Expired entries are dropped before any that are still valid.
- `createConverter` uses it for rates. Conversions for the same pair of currencies that start while a request is running share that request. A failed request is not remembered, so the next conversion tries again.
