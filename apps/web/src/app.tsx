// AGGREGATOR: written once by task 1.a. Nobody edits this file after 1.a (only 7.a may).
// Every route lazy-loads the default export of src/routes/<name>/index.tsx. Tasks replace
// those files and never touch this list.
import { ErrorBoundary, LocationProvider, Route, Router, lazy } from 'preact-iso';
import { Shell } from './ui/shell';
import './styles/global.css';

const Home = lazy(() => import('./routes/home/index'));
const Create = lazy(() => import('./routes/create/index'));
const Vote = lazy(() => import('./routes/vote/index'));
const Results = lazy(() => import('./routes/results/index'));
const Manage = lazy(() => import('./routes/manage/index'));
const Verify = lazy(() => import('./routes/verify/index'));
const How = lazy(() => import('./routes/how/index'));
const Honest = lazy(() => import('./routes/honest/index'));
const Log = lazy(() => import('./routes/log/index'));
const Styleguide = lazy(() => import('./routes/styleguide/index'));
const ProverDev = lazy(() => import('./routes/prover-dev/index'));
const NotFound = lazy(() => import('./routes/not-found/index'));

export function App() {
  return (
    <LocationProvider>
      <Shell>
        <ErrorBoundary>
          <Router>
            <Route path="/" component={Home} />
            <Route path="/new" component={Create} />
            <Route path="/p/:id" component={Vote} />
            <Route path="/p/:id/results" component={Results} />
            <Route path="/p/:id/manage" component={Manage} />
            <Route path="/p/:id/verify" component={Verify} />
            <Route path="/how" component={How} />
            <Route path="/honest" component={Honest} />
            <Route path="/log" component={Log} />
            <Route path="/styleguide" component={Styleguide} />
            <Route path="/dev/prover" component={ProverDev} />
            <Route default component={NotFound} />
          </Router>
        </ErrorBoundary>
      </Shell>
    </LocationProvider>
  );
}
