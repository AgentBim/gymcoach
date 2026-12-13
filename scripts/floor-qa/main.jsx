import React from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider, createMemoryRouter } from 'react-router-dom'
import AthleteToday from '../../src/pages/athlete/AthleteToday'
import AthleteRun from '../../src/pages/athlete/AthleteRun'
import AthleteFinish from '../../src/pages/athlete/AthleteFinish'
import AthletePortalLayout from '../../src/pages/athlete/AthletePortalLayout'
import { date } from './mocks'
const last = localStorage.getItem('floor-qa-route') || '/athlete'
const router = createMemoryRouter([{ path: '/athlete', element: <AthletePortalLayout />, children: [
  { index: true, element: <AthleteToday /> },
  { path: 'run/:workoutId', element: <AthleteRun /> },
  { path: 'finish/:workoutId', element: <AthleteFinish /> },
] }], { initialEntries: [last.includes('?') || last === '/athlete' ? last : last + '?date=' + date] })
router.subscribe(({location}) => localStorage.setItem('floor-qa-route', location.pathname + location.search))
createRoot(document.getElementById('root')).render(<RouterProvider router={router} />)
