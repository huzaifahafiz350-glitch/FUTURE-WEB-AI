import { UiProvider } from '@fwai/ui'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { App } from './app.tsx'
import './index.css'
import { SessionProvider } from './lib/session.tsx'

const client = new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, refetchOnWindowFocus: true } } })
createRoot(document.getElementById('root')!).render(
  <StrictMode><QueryClientProvider client={client}><BrowserRouter><UiProvider><SessionProvider><App /></SessionProvider></UiProvider></BrowserRouter></QueryClientProvider></StrictMode>,
)
