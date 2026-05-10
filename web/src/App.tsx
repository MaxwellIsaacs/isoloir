import { Routes, Route } from 'react-router-dom'
import { Home } from './routes/Home'
import { Create } from './routes/Create'
import { Manage } from './routes/Manage'
import { Election } from './routes/Election'
import { Register } from './routes/Register'
import { Vote } from './routes/Vote'
import { About } from './routes/About'

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/about" element={<About />} />
      <Route path="/create" element={<Create />} />
      <Route path="/election/:id" element={<Election />} />
      <Route path="/election/:id/manage" element={<Manage />} />
      <Route path="/election/:id/register" element={<Register />} />
      <Route path="/election/:id/vote" element={<Vote />} />
    </Routes>
  )
}
