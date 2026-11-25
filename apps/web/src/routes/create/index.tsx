import { PageHead, useDocumentTitle } from '../../ui';
import { CreateForm } from './create-form';

export { CreateForm } from './create-form';

/** The create form on its own page, at /new. */
export default function Route() {
  useDocumentTitle('New poll');
  return (
    <>
      <PageHead label="New poll" title="Ask a question" />
      <CreateForm />
    </>
  );
}
