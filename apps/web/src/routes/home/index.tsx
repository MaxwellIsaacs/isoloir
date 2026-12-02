import { useEffect, useState } from 'preact/hooks';
import { page } from '@sealed/protocol/core';
import { createApi } from '../../lib/api';
import { vault } from '../../lib/vault';
import { Empty, PageHead, useDocumentTitle } from '../../ui';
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
function useMine(): { mine: Mine[]; loaded: boolean } {
  const [mine, setMine] = useState<Mine[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    let ids: string[];
    try {
      ids = vault.listPolls();
    } catch {
      setLoaded(true);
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
      if (!live) return;
      setMine(list.filter((x): x is Mine => x !== null));
      setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, []);
  return { mine, loaded };
}

export default function Route() {
  useDocumentTitle('');
  const { mine, loaded } = useMine();
  return (
    <div class="home">
      <div>
        <PageHead statement title={copy.statement} />
        <CreateForm />
      </div>

      <ul class="home__claims" aria-label="What Isoloir promises">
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

      <section aria-labelledby="your-polls">
        <h2 class="heading" id="your-polls">
          {copy.yours}
        </h2>
        {!loaded ? null : mine.length === 0 ? (
          <Empty class="home__empty" level={3} title={copy.noneTitle}>
            {copy.noneBody}
          </Empty>
        ) : (
          <ul class="home__polls">
            {mine.map((p) => (
              <li class="home__poll" key={p.id}>
                <span class="text-body">{p.question}</span>
                <a href={p.href}>{p.owned ? copy.manage : copy.ballot}</a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
