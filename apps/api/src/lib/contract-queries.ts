// Written from docs/contract/openapi.yaml by `pnpm --filter @opencovers/api contract:queries`. Do not edit.
import type { QueryParameter } from "./query";

/** The query parameters of each operation that takes any. An operation that is not here takes none. */
export const CONTRACT_QUERIES: Record<string, Record<string, QueryParameter>> = {
  "GET /v1/venues/{}/availability": {
    "date": {"type":"string","format":"date","required":true},
    "partySize": {"type":"integer","minimum":1,"required":true},
    "reservationId": {"type":"string"},
    "zone": {"type":"string"},
  },
  "GET /v1/venues/{}/availability/explain": {
    "date": {"type":"string","format":"date","required":true},
    "time": {"type":"string","pattern":"^([01][0-9]|2[0-3]):[0-5][0-9]$","required":true},
    "partySize": {"type":"integer","minimum":1,"required":true},
    "zone": {"type":"string"},
    "reservationId": {"type":"string"},
  },
  "GET /v1/venues/{}/agenda": {
    "date": {"type":"string","format":"date"},
    "night": {"type":"string","format":"date"},
  },
  "GET /v1/venues/{}/pacing": {
    "date": {"type":"string","format":"date","required":true},
  },
  "GET /v1/venues/{}/reservations/search": {
    "dateStart": {"type":"string","format":"date"},
    "dateEnd": {"type":"string","format":"date"},
    "nightStart": {"type":"string","format":"date"},
    "nightEnd": {"type":"string","format":"date"},
    "status": {"type":"string","enum":["booked","seated","attended","no_show","cancelled"],"repeats":true},
  },
  "GET /v1/venues/{}/waitlist": {
    "date": {"type":"string","format":"date"},
  },
  "GET /v1/venues/{}/floor": {
    "date": {"type":"string","format":"date"},
    "time": {"type":"string","pattern":"^([01]\\d|2[0-3]):[0-5]\\d$"},
    "night": {"type":"string","format":"date"},
  },
  "GET /v1/venues/{}/events": {
    "cursor": {"type":"string","minLength":1},
    "limit": {"type":"integer","minimum":1,"maximum":1000},
  },
  "GET /v1/venues/{}/guests": {
    "contact": {"type":"string","minLength":1},
    "name": {"type":"string","minLength":1},
    "cursor": {"type":"string","minLength":1},
    "limit": {"type":"integer","minimum":1,"maximum":200},
  },
  "GET /v1/venues/{}/audit": {
    "cursor": {"type":"string","minLength":1},
    "limit": {"type":"integer","minimum":1,"maximum":200},
  },
  "GET /v1/venues/{}/blocklist": {
    "cursor": {"type":"string","minLength":1},
    "limit": {"type":"integer","minimum":1,"maximum":200},
  },
  "GET /v1/public/{}/availability": {
    "date": {"type":"string","format":"date","required":true},
    "partySize": {"type":"integer","minimum":1,"required":true},
    "zone": {"type":"string"},
  },
  "GET /v1/public/{}/days": {
    "from": {"type":"string","format":"date"},
    "days": {"type":"integer","minimum":1,"maximum":14},
    "partySize": {"type":"integer","minimum":1,"required":true},
  },
};
