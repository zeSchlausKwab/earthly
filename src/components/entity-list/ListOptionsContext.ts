import { createContext, type ReactNode } from 'react'
export const ListOptionsContext = createContext<{
	controls?: ReactNode
	leadingRow?: ReactNode
	activeCount: number
}>({ activeCount: 0 })
