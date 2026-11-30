import type { Migration } from '@otwdesign/sdk'
import { sql } from 'drizzle-orm'

/** The plugin's one table, for `uninstall()` to drop. */
export const TABLE = 'performance_requests'

// One row a request, written only while "Keep request logs for" has a time chosen. Three
// indexes: by time, for the list, the newest first, and for deleting what's too old; by duration,
// for the slowest first; by address, for one visitor's or one network's requests.
export const migrations: Migration[] = [
  {
    id: '0001_requests',
    up: async (db) => {
      await db.execute(sql`
        CREATE TABLE performance_requests (
          id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
          at timestamptz NOT NULL,
          method text NOT NULL,
          path text NOT NULL,
          status smallint,
          duration real NOT NULL,
          queries integer NOT NULL,
          query_time real NOT NULL,
          heap bigint NOT NULL,
          ip inet,
          asn bigint,
          agent text
        )
      `)
      await db.execute(sql`CREATE INDEX performance_requests_at ON performance_requests (at)`)
      await db.execute(
        sql`CREATE INDEX performance_requests_duration ON performance_requests (duration)`,
      )
      await db.execute(sql`CREATE INDEX performance_requests_ip ON performance_requests (ip)`)
    },
  },
]
