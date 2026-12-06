import { lazy, Suspense } from 'react'
import { Toaster } from './components/ui/sonner'
import { TooltipProvider } from './components/ui/tooltip'
import { ChatRuntimeHost } from './features/chat/ChatRuntimeHost.tsx'
import { GeoEditorView } from './features/geo-editor/GeoEditorView'
import { ZapDialogHost } from './features/social/comments/GeoSocialActions'
import { CurrentUserReactionSync } from './features/social/reactions/CurrentUserReactionSync'
import { useTourStore } from './features/tour/store'
import { useIsMobile } from './lib/hooks/useIsMobile'

const LazyTourManager = lazy(() =>
	import('./features/tour/TourManager').then((m) => ({ default: m.TourManager })),
)

export function App() {
	const isMobile = useIsMobile()
	const tourActive = useTourStore((state) => state.isActive)

	return (
		<TooltipProvider>
			<GeoEditorView />
			<ChatRuntimeHost />
			<CurrentUserReactionSync />
			<ZapDialogHost />
			<Toaster
				position={isMobile ? 'top-center' : 'bottom-center'}
				offset={isMobile ? undefined : { bottom: 24 }}
				mobileOffset={{
					top: 'calc(env(safe-area-inset-top) + 12px)',
					right: 8,
					left: 8,
				}}
			/>
			{tourActive ? (
				<Suspense fallback={null}>
					<LazyTourManager />
				</Suspense>
			) : null}
		</TooltipProvider>
	)
}

export default App
