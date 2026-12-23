import {TripTools} from '@/components/trip-tools';
import { loadCommunityOrigins } from '@/lib/community-imports';
import { PublicationControls } from '@/components/community-controls';
import { TravelPreferences } from '@/components/travel-preferences';
import { ActivitySuggestion } from '@/components/activity-suggestion';
import { SuggestionsCenter } from '@/components/suggestions-center';
import { loadPreferences, loadChangeRequests } from '@/lib/collaboration-server';
import type { ChangeRequest, Person, PreferenceRow } from '@/lib/collaboration';
import { TripOverview } from "@/components/trip-overview";
import { ItineraryNavigation } from "@/components/itinerary-navigation";
import { GroupConsensus } from '@/components/group-consensus';
import { PlanningHistory } from '@/components/planning-history';
import { loadTripPeople } from '@/lib/trip-people';
import { loadPlanningReviews } from '@/lib/planning-history-server';
import { DayMap } from "@/components/day-map";
import { PlaceEnrichment } from "@/components/place-enrichment";
import { placesEnabled } from "@/lib/places";
import { RepairItineraryButton } from '@/components/repair-itinerary-button';
import { DestinationHero } from "@/components/destination-hero";
import { normalizeDestination } from "@/lib/destinations";
import type { CSSProperties } from 'react';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Header } from '@/components/header';
import {ItineraryProvenance} from '@/components/itinerary-provenance';
import { GenerateItineraryForm } from '@/components/generate-itinerary-form';
import { ActivityFeedback } from '@/components/activity-feedback';
import { ItineraryWorkspace } from '@/components/itinerary-workspace';
import { loadProposals, preferencesChanged } from '@/lib/itinerary-editing-server';
import type { Proposal } from '@/lib/itinerary-editing';
import { ItineraryVersionSelector } from '@/components/itinerary-version-selector';
import { ManageTravelers } from '@/components/manage-travelers';
import { loadTravelers } from '@/lib/travelers-server';
import type { Traveler } from '@/lib/travelers';
import { createClient } from '@/lib/supabase/server';
import { supabaseConfig } from '@/lib/supabase/config';
import { accessibleTrip, loadFeedback } from '@/lib/feedback-server';
import { emptyFeedback, type FeedbackSummary } from '@/lib/feedback';
import { tripDayCount, validTripId, type ItineraryActivity, type ItineraryVersion } from '@/lib/itinerary';

function formatDate(value: string | null) {
  if (!value) return 'Not set';
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? 'Not set' : new Intl.DateTimeFormat('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  }).format(date);
}

export default async function TripDetail({ params, searchParams }: {
  params: Promise<{ tripId: string }>;
  searchParams: Promise<{ version?: string | string[]; section?: string | string[] }>;
}) {
  const { tripId } = await params;
  const { version: selectedId, section } = await searchParams;
  if (!validTripId(tripId)) notFound();
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/?next=${encodeURIComponent(`/trips/${tripId}`)}`);

  const trip = await accessibleTrip(supabase, tripId, user.id);
  if (!trip) notFound();
  const isOwner = trip.user_id === user.id;
  const communityOrigin = (await loadCommunityOrigins(supabase, [tripId]))[0];
  const publication = isOwner ? await supabase.from('community_posts').select('id,status,description').eq('source_trip_id', tripId).maybeSingle() : { data: null, error: null };
  let travelers: Traveler[] = [];
  let travelersError = false;
  if (isOwner) {
    try { travelers = await loadTravelers(supabase, tripId); }
    catch { travelersError = true; }
  }

  const versions: ItineraryVersion[] = [];
  let versionError = false;
  let cursor: number | undefined;
  while (true) {
    let query = supabase.from('itinerary_versions')
      .select('id,version_number,source,created_at').eq('trip_id', tripId)
      .order('version_number', { ascending: false }).limit(200);
    if (cursor !== undefined) query = query.lt('version_number', cursor);
    const { data, error } = await query;
    if (error) { versionError = true; break; }
    if (!data?.length) break;
    versions.push(...data);
    cursor = data[data.length - 1].version_number;
  }
  const publishedState = versions.length ? await supabase.rpc('current_published_itinerary', { p_trip_id: tripId }) : { data: null, error: null };
  const publishedId = publishedState.data?.id ?? (publishedState.error ? versions[0]?.id : null);
  const version = selectedId ? versions.find(entry => entry.id === selectedId) : versions.find(entry => entry.id === publishedId) ?? versions[0];
  if (selectedId && !version && !versionError) notFound();
  const isCurrent = !!version && version.id === publishedId;
  let items: (ItineraryActivity & { id: string })[] = [];
  let itemsError = false;
  if (version) {
    const result = await supabase.from('itinerary_items')
      .select('id,day_number,position,start_time,title,description,location')
      .eq('version_id', version.id).order('day_number').order('position');
    items = result.data ?? [];
    itemsError = !!result.error;
    // Temporary server-side diagnostics for comparing local and production reads.
    console.info('[Trip itinerary diagnostic]', JSON.stringify({
      projectHost: new URL(supabaseConfig().url).hostname,
      userId: user.id,
      tripId,
      role: isOwner ? 'owner' : 'member',
      selectedVersionId: version.id,
      selectedVersionNumber: version.version_number,
      returnedCount: items.length,
      error: result.error ? { code: result.error.code, message: result.error.message } : null,
    }));
  }
  let feedback: Record<string, FeedbackSummary> = {};
  let feedbackError = false;
  if (!itemsError && items.length) {
    try { feedback = await loadFeedback(supabase, items.map(item => item.id), user.id, tripId); }
    catch { feedbackError = true; }
  }
  let preferences: PreferenceRow[] = [];
  let preferencePeople: Person[] = [];
  let preferencesError = false;
  try {
    const group = await loadPreferences(supabase, tripId);
    preferences = group.preferences; preferencePeople = group.people;
  } catch { preferencesError = true; }
  let requests: ChangeRequest[] = [];
  let requestsError = false;
  if (version) {
    try {
      requests = await loadChangeRequests(supabase, tripId, version.id);
      if (!isOwner) requests = requests.filter(row => row.created_by === user.id);
    } catch { requestsError = true; }
  }
  let generationIssue = '';
  try {
    tripDayCount(trip.start_date, trip.end_date);
    if (!trip.destination?.trim()) generationIssue = 'Add a destination to this trip before generating.';
  } catch (error) {
    generationIssue = error instanceof Error ? error.message : 'Check this trip’s dates.';
  }
  let proposals: Proposal[] = [];
  let preferenceChanges: boolean | null = null;
  let editingError = !!publishedState.error;
  if (version && items.length && !generationIssue) {
    try {
      [proposals, preferenceChanges] = await Promise.all([
        loadProposals(supabase, tripId, version.id), preferencesChanged(supabase, tripId),
      ]);
    } catch { editingError = true; }
  }
  const days = [...new Set(items.map(item => item.day_number))];
  const people = await loadTripPeople(supabase, tripId).catch(() => null);
  const participantIds = people ? [...new Set([trip.user_id, ...people.map(person => person.user_id)])] : null;
  let planningReviews: Record<string, { reviewed: number; total: number }> | null = null;
  if (participantIds && !versionError) {
    try { planningReviews = await loadPlanningReviews(supabase, versions.map(entry => entry.id), participantIds); }
    catch { /* History enrichment must not prevent reading the itinerary. */ }
  }

  return (
    <>
      <Header signedIn active="trips" />
      {days.length > 0 && <ItineraryNavigation key={version?.id} days={days.map(day => {
        const locations = items.filter(item => item.day_number === day).map(item => item.location?.trim()).filter((location): location is string => !!location);
        // Match destination segments actually present in activity addresses; never invent a city.
        const candidates = String(trip.destination ?? '').split(/[,;→]/).map(part => part.trim()).filter(Boolean);
        const matched = candidates.filter(city => locations.some(location => location.toLocaleLowerCase().split(',').some(part => part.trim().toLocaleLowerCase() === city.toLocaleLowerCase())));
        return { day, location: matched.slice(0, 2).join(' · ') || locations[0] || 'See activities' };
      })} />}
      <main id="trip-top" tabIndex={-1} className={`page-shell mode-detail py-12 ${days.length ? "has-day-navigation" : ""}`} data-travel-theme={normalizeDestination(trip.destination ?? "").theme}>
        <Link href="/trips" className="text-sm font-semibold text-teal-800">← Back to your trips</Link>
        <div className="dashboard-banner trip-detail-banner">
          <div className="min-w-0">
            <p className="eyebrow">YOUR NEXT ADVENTURE</p>
            <h1 className="page-title break-words">{trip.title?.trim() || 'Untitled adventure'}</h1>
            <p className="mt-4 break-words text-lg text-slate-600">{normalizeDestination(trip.destination ?? '').canonical}</p>
            <p className="mt-2 text-sm text-slate-500">{formatDate(trip.start_date)} – {formatDate(trip.end_date)}</p>
            {communityOrigin && <div className="trip-origin">
              <span className="trip-origin-badge">{communityOrigin.adopted_at ? 'Owned' : `Shared by ${communityOrigin.author_name}`}</span>
              <p>{communityOrigin.adopted_at ? `Originally shared by ${communityOrigin.author_name}` : 'Your independent copy · Edit or revise with AI'}</p>
            </div>}
          </div>
          <div className="trip-detail-cover"><DestinationHero tripId={tripId} destination={trip.destination ?? ""} /></div>
        </div>
        <TripTools header={<>
        {isOwner && <PublicationControls tripId={tripId} post={publication.data} unavailable={!!publication.error} />}
        {isOwner && !placesEnabled() && <p className="notice mt-4">Google place details and map previews are not enabled for this deployment. Configure the server Places API key to enable them; your itinerary and place search links remain available.</p>}
        </>} initialSection={section==='decisions'?'Group Decisions':'Itinerary'} tripId={tripId} versionId={version?.id??null} userId={user.id} isOwner={isOwner} destination={trip.destination??''} start={trip.start_date??''} end={trip.end_date??''} members={isOwner && <ManageTravelers
          key={`${tripId}:${travelersError}:${JSON.stringify(travelers)}`}
          tripId={tripId} ownerId={user.id} initialTravelers={travelers} loadError={travelersError}
        />}>
        <TravelPreferences tripId={tripId} userId={user.id} people={preferencePeople} preferences={preferences} error={preferencesError}>
          {isOwner && !versionError && !version && !generationIssue && <GenerateItineraryForm tripId={tripId} submitted={preferences.length} total={preferencePeople.length} preferencesError={preferencesError} />}
        </TravelPreferences>
        {versionError ? (
          <div className="notice mt-8" role="alert">Your saved itinerary could not be loaded. Refresh to try again. Generation is unavailable until we can check existing versions.</div>
        ) : version ? (
          <section className="itinerary-version itinerary-journal mt-10" aria-labelledby="itinerary-heading">
            <div className="section-heading flex flex-wrap items-center justify-between gap-3">
              <div><p className="eyebrow">THE PLAN, DAY BY DAY</p><h2 id="itinerary-heading" className="mt-3 text-2xl font-semibold">Your itinerary</h2></div>
              <span key={version.id} className="pill version-badge">Version {version.version_number} · {communityOrigin?.imported_version_id === version.id ? 'Saved from Community' : version.source === 'manual' ? 'Manually edited' : 'AI generated'}</span>
            </div>
            {!isOwner && !feedbackError && !itemsError && items.length > 0 && <div className="my-5 max-w-md">
              <p className="mb-2 flex items-center gap-2 text-sm text-slate-500">
                {items.some(item => !feedback[item.id]?.mine) && <span className="status-dot" aria-hidden="true" />}
                Your feedback: {items.filter(item => feedback[item.id]?.mine).length} of {items.length} activities
              </p>
              <div className="feedback-progress-track" role="progressbar" aria-label="Your itinerary feedback completion" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={items.filter(item => feedback[item.id]?.mine).length}>
                <div className="feedback-progress-fill" style={{ transform: `scaleX(${items.filter(item => feedback[item.id]?.mine).length / items.length})` }} />
              </div>
            </div>}
            {!itemsError && items.length > 0 && <div className={`trip-summary-grid ${isCurrent ? 'with-consensus' : ''}`}>
              <TripOverview key={version.id} days={days.map(day => ({ day, summary: items.filter(item => item.day_number === day).map(item => item.title).join(' → ') }))} />
              {isCurrent && <GroupConsensus itemIds={items.map(item => item.id)} feedback={feedbackError ? null : feedback} participants={participantIds} />}
            </div>}
            <PlanningHistory tripId={tripId} versions={versions} selectedId={version.id} reviews={planningReviews} />
            <ItineraryVersionSelector tripId={tripId} versions={versions} selectedId={version.id} />
            <p className="mt-3 text-sm text-slate-500">{!itemsError && !items.length ? 'No complete itinerary has been saved for this version yet.' : isCurrent ? 'Your latest saved plan.' : 'An earlier saved plan. Votes are read-only for this version.'} Check opening hours and availability before you go.</p>
            {!isCurrent && publishedId && <Link href={`/trips/${tripId}`} className="button-secondary mt-4">Back to current itinerary</Link>}
            {items.length > 0 && <SuggestionsCenter key={`suggestions:${version.id}`} tripId={tripId} requests={requests} people={preferencePeople} items={items} isOwner={isOwner} isCurrent={isCurrent} versionNumber={version.version_number} error={requestsError} />}
            {itemsError ? (
              <p className="notice mt-6" role="alert">Your activities could not be loaded. Please refresh to try again.</p>
            ) : items.length === 0 ? (
              <div className="notice mt-6">
                <p>This generation attempt did not produce a complete saved itinerary. Your trip details, preferences and bookings are still saved.</p>
                {isOwner && ['ai_initial', 'ai_revision'].includes(version.source) && <RepairItineraryButton key={version.id} tripId={tripId} versionId={version.id} />}
              </div>
            ) : <ItineraryWorkspace tripId={tripId} versionId={version.id} items={items} days={generationIssue ? 0 : tripDayCount(trip.start_date, trip.end_date)} isOwner={isOwner} isCurrent={isCurrent} proposals={proposals} people={preferencePeople} changed={preferenceChanges} loadError={editingError || !!generationIssue}>
              <ItineraryProvenance tripId={tripId} versionId={version.id} versionNumber={version.version_number}/>
              {days.map(day => (
              <section key={`${version.id}:${day}`} className="itinerary-version itinerary-day mt-8" aria-labelledby={`day-${day}`}>
                <h3 id={`day-${day}`} tabIndex={-1} className="day-label mb-4 text-lg font-semibold">DAY {String(day).padStart(2, '0')}</h3>
                <ol className="itinerary-timeline">
                  {items.filter(item => item.day_number === day).map((item, index) => (
                    <li key={item.id} style={{ "--entrance-delay": `${Math.min(index, 4) * 30}ms` } as CSSProperties} className="activity-card timeline-activity">
                      <p className="timeline-time text-sm font-semibold">{item.start_time?.slice(0, 5) || 'Flexible'}</p>
                      <div className="min-w-0 flex-1">
                        <h4 className="break-words text-lg font-semibold">{item.title}</h4>
                        {item.location && <p className="mt-1 break-words text-sm font-medium text-teal-800">{item.location}</p>}
                        {item.description && <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6 text-slate-600">{item.description}</p>}
                        <div className="activity-support-layout">
                        {placesEnabled() && <PlaceEnrichment tripId={tripId} itemId={item.id} />}
                        <ActivityFeedback
                          key={`${item.id}:${user.id}:${feedbackError ? 'unavailable' : JSON.stringify(feedback[item.id] ?? emptyFeedback())}`}
                          tripId={tripId}
                          itemId={item.id}
                          title={item.title}
                          readOnly={!isCurrent}
                          initialSummary={feedbackError ? null : feedback[item.id] ?? emptyFeedback()}
                        >
                          {isCurrent && <ActivitySuggestion tripId={tripId} itemId={item.id} versionId={version.id} title={item.title} />}
                        </ActivityFeedback>
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
                <DayMap tripId={tripId} versionId={version.id} day={day} destination={trip.destination ?? ""} items={items.filter(item => item.day_number === day)} />
              </section>
            ))}
            </ItineraryWorkspace>}
          </section>
        ) : !isOwner ? (
          <p className="notice mt-8">Your trip owner hasn’t generated an itinerary yet. Once it’s ready, you can share feedback on each activity.</p>
        ) : generationIssue ? (
          <section className="settings-card mt-8">
            <h2 className="text-2xl font-semibold">Generate itinerary with AI</h2>
            <p className="notice mt-4" role="alert">{generationIssue}</p>
          </section>
        ) : null}
        </TripTools>
      <div id="trip-end" tabIndex={-1} className="trip-end-anchor"><span>End of trip</span><a href="#trip-top">Back to top ↑</a></div>
      </main>
    </>
  );
}
