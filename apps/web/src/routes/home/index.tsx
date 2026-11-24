import { useEffect, useState } from 'preact/hooks';
import { page } from '@sealed/protocol/core';
import { createApi } from '../../lib/api';
import { vault } from '../../lib/vault';
import { PageHead, useDocumentTitle } from '../../ui';
import { CreateForm } from '../create/create-form';
import { copy } from './copy';
import './home.css';

const api = createApi();
const MAX_LISTED = 8;

interface Mine {
  id: string;
  href: string;
  owned: boolean;
  question: string;
}

/** Polls this browser created or voted in, read from the vault. */
function useMine(): Mine[] {
  const [mine, setMine] = useState<Mine[]>([]);
  useEffect(() => {
    let live = true;
    let ids: string[];
    try {
      ids = vault.listPolls();
    } catch {
      return;
    }
    const rows = ids.slice(0, MAX_LISTED).flatMap((id) => {
      try {
        const admin = vault.get('admin', id);
        return [{ id, owned: !!admin, href: admin ? page.manage(id, admin.admin_secret) : page.vote(id) }];
      } catch {
        return [];
      }
    });
    void Promise.all(
      rows.map(async (r): Promise<Mine | null> => {
        try {
          const got = await api.getPoll(r.id);
          return { ...r, question: got.poll.def.questions[0]?.prompt ?? copy.unnamed };
        } catch (e) {
          // A poll the server no longer knows is not worth listing. Any other failure keeps the row.
          return e instanceof Error && 'code' in e && (e as { code: string }).code === 'not_found' ? null : { ...r, question: copy.unnamed };
        }
      }),
    ).then((list) => {
      if (live) setMine(list.filter((x): x is Mine => x !== null));
    });
    return () => {
      live = false;
    };
  }, []);
  return mine;
}

export default function Route() {
  useDocumentTitle('');
  const mine = useMine();
  return (
    <div class="home">
      <div>
        <PageHead statement title={copy.statement} />
        <CreateForm />
      </div>

      <ul class="home__claims" aria-label="What Sealed promises">
        {copy.claims.map((c) => (
          <li key={c.label}>
            <span class="label">{c.label}</span>
            <span class="text-body">{c.text}</span>
          </li>
        ))}
      </ul>

      <ul class="home__links">
        <li>
          <a href="/how">{copy.how}</a>
        </li>
        <li>
          <a href="/honest">{copy.honest}</a>
        </li>
      </ul>

      {mine.length > 0 ? (
        <section aria-labelledby="your-polls">
          <h2 class="heading" id="your-polls">
            {copy.yours}
          </h2>
          <ul class="home__polls">
            {mine.map((p) => (
              <li class="home__poll" key={p.id}>
                <span class="text-body">{p.question}</span>
                <a href={p.href}>{p.owned ? copy.manage : copy.ballot}</a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
