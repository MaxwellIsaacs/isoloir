import { PageHead, useDocumentTitle } from '../../ui';
import { copy } from './copy';

export default function NotFound() {
  useDocumentTitle('Page not found');
  return (
    <div data-not-found="">
      <PageHead label={copy.label} title={copy.title}>
        {copy.body}
      </PageHead>
      <p class="not-found__actions">
        <a class="btn btn--primary" href="/">
          {copy.home}
        </a>
        <a class="btn btn--secondary" href="/new">
          {copy.create}
        </a>
      </p>
    </div>
  );
}
