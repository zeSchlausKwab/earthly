import {
	BookOpen,
	Clock,
	Database,
	Eye,
	Globe,
	Map as MapIcon,
	MessageSquare,
	Plus,
	Radio,
	Search,
} from 'lucide-react'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { AccountMenuButton } from '@/features/auth/AccountMenuButton'
import { cn } from '@/lib/utils'
import { MeMenu } from '../components/margin-shell/MeMenu'

export interface GeoEditorMobileDockProps {
	mobileMapIsCovered: boolean
	mobileBrowseIsOpen: boolean
	threadVisible: boolean
	mobilePanelOpen: boolean
	currentUserPubkey: string | null
	retainedDraftCount: number
	inboxUnreadCount: number
	onShowBareMobileMap: () => void
	onShowMobileBrowse: () => void
	onStartCreate: (create: () => void) => void
	onStartNewDataset: () => void
	onCreateTimeMap?: () => void
	onCreateContext: () => void
	onCreateStory: () => void
	onCreateSighting: () => void
	onShareLocation: () => void
	onChatClick: () => void
	onNavigateFromMobileMe: (href: string) => void
	onOpenDiscover: () => void
	onTakeDiscoverTour: () => void
}

export function GeoEditorMobileDock({
	mobileMapIsCovered,
	mobileBrowseIsOpen,
	threadVisible,
	mobilePanelOpen,
	currentUserPubkey,
	retainedDraftCount,
	inboxUnreadCount,
	onShowBareMobileMap,
	onShowMobileBrowse,
	onStartCreate,
	onStartNewDataset,
	onCreateTimeMap,
	onCreateContext,
	onCreateStory,
	onCreateSighting,
	onShareLocation,
	onChatClick,
	onNavigateFromMobileMe,
	onOpenDiscover,
	onTakeDiscoverTour,
}: GeoEditorMobileDockProps) {
	return (
		<nav
			aria-label="Primary"
			data-tour="mobile-dock"
			className="fixed inset-x-0 bottom-0 z-[60] flex min-h-[calc(var(--mobile-dock-height)+env(safe-area-inset-bottom))] items-stretch justify-around border-t border-border bg-[var(--surface-chrome)] px-1 pb-[env(safe-area-inset-bottom)] md:hidden"
		>
			<button
				type="button"
				onClick={onShowBareMobileMap}
				aria-label={mobileMapIsCovered ? 'Just map' : 'Map'}
				data-tour="mobile-dock-map"
				className="flex flex-1 flex-col items-center justify-center gap-0.5 text-[9px] text-muted-foreground transition-colors hover:text-foreground"
			>
				<MapIcon className="h-5 w-5" />
				{mobileMapIsCovered ? 'Just map' : 'Map'}
			</button>
			<button
				type="button"
				onClick={onShowMobileBrowse}
				aria-pressed={mobileBrowseIsOpen}
				data-tour="mobile-dock-browse"
				className={cn(
					'flex flex-1 flex-col items-center justify-center gap-0.5 text-[9px] transition-colors',
					mobileBrowseIsOpen ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
				)}
			>
				<Search className="h-5 w-5" />
				Browse
			</button>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<button
						type="button"
						aria-label="Create"
						data-tour="mobile-create"
						className="flex flex-1 flex-col items-center justify-center"
					>
						<span className="flex h-8 w-8 items-center justify-center rounded-[3px] bg-primary text-primary-foreground shadow-sm">
							<Plus className="h-5 w-5" />
						</span>
					</button>
				</DropdownMenuTrigger>
				<DropdownMenuContent
					side="top"
					align="center"
					sideOffset={12}
					collisionPadding={12}
					aria-label="Create"
					className="z-[70] w-[calc(100dvw-24px)] max-w-md max-h-[min(70dvh,var(--radix-dropdown-menu-content-available-height))] overscroll-contain rounded-none p-2 [&_[role=menuitem]]:min-h-16 [&_[role=menuitem]]:gap-4 [&_[role=menuitem]]:rounded-none [&_[role=menuitem]]:px-3 [&_[role=menuitem]]:py-3"
				>
					<DropdownMenuLabel className="px-3 py-2 font-mono text-[10px] uppercase tracking-widest">
						Create
					</DropdownMenuLabel>
					<DropdownMenuSeparator />
					<DropdownMenuItem aria-label="Map" onSelect={() => onStartCreate(onStartNewDataset)}>
						<Database className="size-5" />
						<span className="min-w-0">
							<span className="block text-base font-medium">Map</span>
							<span className="block text-xs text-muted-foreground">
								Draw points, lines, and areas
							</span>
						</span>
					</DropdownMenuItem>
					{onCreateTimeMap ? (
						<DropdownMenuItem aria-label="Time Map" onSelect={() => onStartCreate(onCreateTimeMap)}>
							<Clock className="size-5" />
							<span className="min-w-0">
								<span className="block text-base font-medium">Time Map</span>
								<span className="block text-xs text-muted-foreground">
									Track how a place changes over time
								</span>
							</span>
						</DropdownMenuItem>
					) : null}
					<DropdownMenuItem aria-label="Atlas" onSelect={() => onStartCreate(onCreateContext)}>
						<Globe className="size-5" />
						<span className="min-w-0">
							<span className="block text-base font-medium">Atlas</span>
							<span className="block text-xs text-muted-foreground">
								Organize maps around a topic
							</span>
						</span>
					</DropdownMenuItem>
					<DropdownMenuItem aria-label="Story" onSelect={() => onStartCreate(onCreateStory)}>
						<BookOpen className="size-5" />
						<span className="min-w-0">
							<span className="block text-base font-medium">Story</span>
							<span className="block text-xs text-muted-foreground">
								Write with maps and inline views
							</span>
						</span>
					</DropdownMenuItem>
					<DropdownMenuItem aria-label="Sighting" onSelect={() => onStartCreate(onCreateSighting)}>
						<Eye className="size-5" />
						<span className="min-w-0">
							<span className="block text-base font-medium">Sighting</span>
							<span className="block text-xs text-muted-foreground">
								Share something you’ve seen
							</span>
						</span>
					</DropdownMenuItem>
					<DropdownMenuItem
						aria-label="Live beacon"
						onSelect={() => onStartCreate(onShareLocation)}
					>
						<Radio className="size-5" />
						<span className="min-w-0">
							<span className="block text-base font-medium">Live beacon</span>
							<span className="block text-xs text-muted-foreground">Share your live location</span>
						</span>
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<button
				type="button"
				onClick={onChatClick}
				aria-pressed={threadVisible && mobilePanelOpen}
				className={cn(
					'flex flex-1 flex-col items-center justify-center gap-0.5 text-[9px] transition-colors',
					threadVisible && mobilePanelOpen
						? 'text-primary'
						: 'text-muted-foreground hover:text-foreground',
				)}
			>
				<MessageSquare className="h-5 w-5" />
				Chat
			</button>
			<MeMenu
				mobile
				currentUserPubkey={currentUserPubkey}
				draftCount={retainedDraftCount}
				unreadCount={inboxUnreadCount}
				onNavigate={onNavigateFromMobileMe}
				onShareLive={() => onStartCreate(onShareLocation)}
				onDiscover={onOpenDiscover}
				onTakeTour={onTakeDiscoverTour}
				trigger={<AccountMenuButton pubkey={currentUserPubkey} mobile data-tour="mobile-dock-me" />}
			/>
		</nav>
	)
}
