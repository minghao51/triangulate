import { lazy } from 'react';
import { CaseRouteBoundary } from './case-route-guard';

const Dashboard = lazy(() => import('../pages/Dashboard'));
const CaseExplorer = lazy(() => import('../pages/CaseExplorer'));
const OperatorLaunchGuide = lazy(() => import('../pages/OperatorLaunchGuide'));
const CaseIntelligenceCenter = lazy(() => import('../pages/CaseIntelligenceCenter'));
const PipelineMonitor = lazy(() => import('../pages/PipelineMonitor'));
const CorroborationNetwork = lazy(() => import('../pages/CorroborationNetwork'));
const SourceAnalysis = lazy(() => import('../pages/SourceAnalysis'));
const NarrativeLandscape = lazy(() => import('../pages/NarrativeLandscape'));
const MonitoringCenter = lazy(() => import('../pages/MonitoringCenter'));
const AiIntegrationInfo = lazy(() => import('../pages/AiIntegrationInfo'));

// Top-level pages live in this registry so new routes default to lazy loading.
export const appRoutes = [
  { path: 'dashboard', element: <Dashboard /> },
  { path: 'cases', element: <CaseExplorer /> },
  { path: 'cases/new', element: <OperatorLaunchGuide /> },
  {
    path: 'cases/:id/*',
    element: (
      <CaseRouteBoundary>
        <CaseIntelligenceCenter />
      </CaseRouteBoundary>
    ),
  },
  {
    path: 'cases/:id/pipeline',
    element: (
      <CaseRouteBoundary>
        <PipelineMonitor />
      </CaseRouteBoundary>
    ),
  },
  {
    path: 'cases/:id/network',
    element: (
      <CaseRouteBoundary>
        <CorroborationNetwork />
      </CaseRouteBoundary>
    ),
  },
  {
    path: 'cases/:id/sources',
    element: (
      <CaseRouteBoundary>
        <SourceAnalysis />
      </CaseRouteBoundary>
    ),
  },
  {
    path: 'cases/:id/narratives',
    element: (
      <CaseRouteBoundary>
        <NarrativeLandscape />
      </CaseRouteBoundary>
    ),
  },
  { path: 'monitoring', element: <MonitoringCenter /> },
  { path: 'ai-info', element: <AiIntegrationInfo /> },
] as const;
