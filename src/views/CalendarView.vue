<template>
  <div ref="rootEl" class="calendar-view">
    <UpdateBanner />
    <!-- Sidebar: calendar list -->
    <aside class="sidebar">
      <div class="sidebar-header">
        <span class="sidebar-title">{{ t('Calendar') }}</span>
        <button
          class="btn-reload"
          :class="{ spinning: loading }"
          :title="t('Refresh')"
          :aria-label="t('Refresh')"
          @click="reload"
        >
          ↻
        </button>
        <button class="btn-new-event" @click="openNewEvent()">{{ t('+ New') }}</button>
      </div>

      <ViewSwitcher active="calendar" />

      <EventSearch :search="runSearch" @select="goToEvent" />

      <div class="calendars-header">
        <span class="calendars-label">{{ t('Calendars') }}</span>
        <button
          class="btn-cal-transfer"
          :title="t('Import events from a file')"
          :aria-label="t('Import events from a file')"
          :disabled="!activeCalendarHref || transferBusy"
          @click="pickImportFile"
        >
          &#8595;
        </button>
        <button
          class="btn-cal-transfer"
          :title="t('Export this calendar')"
          :aria-label="t('Export this calendar')"
          :disabled="!activeCalendarHref || transferBusy"
          @click="handleExport"
        >
          &#8593;
        </button>
        <button
          class="btn-new-cal"
          :title="t('New Calendar')"
          :aria-label="t('New Calendar')"
          @click="calendarDialogOpen = true"
        >
          +
        </button>
      </div>

      <input
        ref="importInputRef"
        type="file"
        accept=".ics,text/calendar"
        class="import-input"
        @change="handleImportFile"
      />

      <p v-if="transferMessage" class="transfer-msg" role="status">{{ transferMessage }}</p>

      <ul class="calendar-list">
        <li
          v-for="cal in eventCalendars"
          :key="cal.href"
          :class="{ active: activeCalendarHref === cal.href }"
        >
          <input
            type="checkbox"
            :checked="!hiddenCalendars.has(cal.href)"
            :aria-label="labelFor('Show “%{name}”', cal.displayName)"
            @click.stop="toggleCalendar(cal.href)"
          />
          <span
            class="cal-dot"
            :style="{ backgroundColor: cal.color ?? DEFAULT_CALENDAR_COLOR }"
            aria-hidden="true"
          />
          <!-- The bare @click.stop below is a measured equivalent (#223): no
               ancestor of this field has a click handler today, so stopping
               here changes nothing that can be observed. Kept because every
               other control in this row stops as well, and the day the row
               itself becomes clickable - selecting a calendar by clicking
               anywhere in it is the obvious next request - a click inside the
               rename field would select the calendar it is renaming. -->
          <input
            v-if="renamingHref === cal.href"
            ref="renameInputRef"
            v-model="renameValue"
            class="cal-rename-input"
            :aria-label="labelFor('Rename “%{name}”', cal.displayName)"
            @keydown.enter.stop="commitRename(cal.href)"
            @keydown.escape.stop="renamingHref = null"
            @blur="commitRename(cal.href)"
            @click.stop
          />
          <!-- A real button, not a span with a click handler: selecting a
               calendar has to work from the keyboard, and F2 is the rename
               shortcut every file manager uses, since a double click is not
               something a keyboard can produce. -->
          <button
            v-else
            type="button"
            class="cal-name"
            :aria-pressed="activeCalendarHref === cal.href"
            @click="activeCalendarHref = cal.href"
            @dblclick.stop="startRename(cal)"
            @keydown.f2.stop.prevent="startRename(cal)"
          >
            {{ cal.displayName }}
          </button>
          <button
            v-if="renamingHref !== cal.href"
            class="btn-cal-edit"
            :title="t('Edit calendar')"
            :aria-label="t('Edit calendar')"
            @click.stop="editingCalendar = cal"
          >
            &#9881;
          </button>
        </li>
      </ul>

      <p v-if="error" class="error-msg">{{ error }}</p>

      <!-- Subscriptions section -->
      <div class="calendars-header">
        <span class="calendars-label">{{ t('Subscriptions') }}</span>
        <button
          class="btn-new-cal"
          :title="t('Add Subscription')"
          :aria-label="t('Add Subscription')"
          @click="subscriptionDialogOpen = true"
        >
          +
        </button>
      </div>

      <ul class="calendar-list">
        <li v-for="sub in subscriptions" :key="sub.id">
          <input
            type="checkbox"
            :checked="sub.enabled"
            :aria-label="labelFor('Show “%{name}”', sub.name)"
            @click.stop="toggleSubscription(sub.id)"
          />
          <span class="cal-dot" :style="{ backgroundColor: sub.color }" aria-hidden="true" />
          <button
            type="button"
            class="cal-name sub-name"
            :title="t('Show URL and QR code')"
            :aria-label="labelFor('Show URL and QR code for “%{name}”', sub.name)"
            @click.stop="sharingSubscription = sub"
          >
            {{ sub.name }}
          </button>
          <FeedStatus
            :name="sub.name"
            :loading="fetchingSubscriptions.has(sub.id)"
            :error="subscriptionErrors[sub.id]"
          />
          <button
            class="btn-sub-remove"
            :title="t('Delete')"
            :aria-label="labelFor('Delete “%{name}”', sub.name)"
            @click.stop="removeSubscription(sub.id)"
          >
            ×
          </button>
        </li>
      </ul>

      <div class="sidebar-footer">
        <button class="help-link" @click="helpOpen = true">? {{ t('Help') }}</button>
      </div>
    </aside>

    <!-- Main calendar area -->
    <main class="calendar-main">
      <!-- Every load - month change, reload, a slow feed - shows the bar; it
           blocks nothing. The centred spinner is only for the empty first load,
           when there is no grid content to look at yet. -->
      <div v-if="busy" class="loading-bar" role="progressbar" :aria-label="t('Loading…')" />
      <div v-if="loading && !events.length" class="loading-overlay">
        <div class="spinner" />
      </div>

      <FullCalendar ref="fcRef" :options="calendarOptions" />
    </main>

    <!-- Help overlay -->
    <HelpView v-if="helpOpen" @close="helpOpen = false" />

    <!-- Some of what belongs in this range was dropped by an expansion guard, so
         a day drawn empty is not necessarily empty. role="status" and not
         "alert": the calendar still works, and interrupting a screen reader
         mid-sentence over it would be the wrong trade (#118). -->
    <p v-if="eventsTruncated || subscriptionsTruncated" class="truncation-notice" role="status">
      {{ t('Some repeating events are not shown: there were too many to expand.') }}
    </p>

    <!-- A different cause with the same symptom, and so a notice of its own: an
         object of the collection could not be read at all, so an event that is
         on the server is on no day of the grid. It cannot say which event -
         being unreadable is why - but saying nothing left the user looking at a
         day that is wrong with no way to know (#112). -->
    <p
      v-if="eventsUnreadable > 0 || subscriptionsUnreadable > 0"
      class="truncation-notice"
      role="status"
    >
      {{ t('Some events are not shown: the server sent them in a form that could not be read.') }}
    </p>

    <!-- Failure notice. role="alert" so a screen reader announces it without
         the page being taken over the way alert() takes it over. -->
    <div v-if="failure" class="failure-notice" role="alert">
      <div class="failure-text">
        <strong>{{ failure.message }}</strong>
        <small v-if="failure.detail">{{ failure.detail }}</small>
      </div>
      <button
        type="button"
        class="failure-dismiss"
        :aria-label="t('Dismiss')"
        :title="t('Dismiss')"
        @click="failure = null"
      >
        ×
      </button>
    </div>

    <!-- Calendar dialog: creation, or editing when a calendar is passed -->
    <CalendarDialog
      v-if="calendarDialogOpen || editingCalendar"
      :key="editingCalendar?.href ?? 'new'"
      :calendar="editingCalendar ?? undefined"
      :event-count="editingCalendarEventCount"
      :busy="saving"
      :error="calendarDialogError"
      @create="handleCreateCalendar"
      @save="handleSaveCalendar"
      @delete="handleDeleteCalendar"
      @close="closeCalendarDialog"
    />

    <!-- Subscription URL / QR dialog -->
    <SubscriptionShareDialog
      v-if="sharingSubscription"
      :subscription="sharingSubscription"
      @close="sharingSubscription = null"
    />

    <!-- Subscription dialog -->
    <SubscriptionDialog
      v-if="subscriptionDialogOpen"
      @add="
        (url, name, color) => {
          addSubscription(url, name, color)
          subscriptionDialogOpen = false
        }
      "
      @close="subscriptionDialogOpen = false"
    />

    <!-- Moving or resizing one event of a series needs a scope, like saving -->
    <ScopeDialog
      v-if="movePrompt"
      :title="t('Move event')"
      :question="t('Which events should the change apply to?')"
      :options="moveOptions"
      :confirm-label="t('Apply')"
      :busy="moveBusy"
      :error="moveError"
      @confirm="applyMoveScope"
      @cancel="cancelMoveScope"
    />

    <!-- Event dialog -->
    <EventDialog
      v-if="dialogOpen"
      :event="editingEvent"
      :default-start="pendingStart ?? undefined"
      :default-end="pendingEnd ?? undefined"
      :default-all-day="pendingAllDay ?? undefined"
      :calendars="eventCalendars"
      :active-calendar-href="activeCalendarHref"
      :saving="saving"
      @save="handleCreate"
      @update="handleUpdate"
      @update-instance="handleUpdateInstance"
      @update-following="handleUpdateFollowing"
      @delete="handleDelete"
      @delete-occurrence="handleDeleteOccurrence"
      @delete-following="handleDeleteFollowing"
      @close="dialogOpen = false"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import UpdateBanner from '@/components/UpdateBanner.vue'
import FullCalendar from '@fullcalendar/vue3'
import type {
  CalendarOptions,
  EventClickInfo,
  DateSelectInfo,
  DatesSetInfo,
  EventDropInfo,
  EventResizeDoneInfo,
  EventDisplayInfo,
  DayCellInfo,
  ButtonInfo,
  MountInfo
} from '@fullcalendar/vue3'
import dayGridPlugin from '@fullcalendar/vue3/daygrid'
import timeGridPlugin from '@fullcalendar/vue3/timegrid'
import listPlugin from '@fullcalendar/vue3/list'
import interactionPlugin from '@fullcalendar/vue3/interaction'
import classicTheme from '@fullcalendar/vue3/themes/classic'
// v7 ships no stylesheet of its own - v6 injected one - so without these three
// the calendar renders as unstyled divs. The skeleton carries the layout core
// depends on, the theme the look, and the palette the stock colours that the
// OpenCloud role tokens further down override for this calendar alone.
import '@fullcalendar/vue3/skeleton.css'
import '@fullcalendar/vue3/themes/classic/theme.css'
import '@fullcalendar/vue3/themes/classic/palette.css'
import EventDialog from '@/components/EventDialog.vue'
import ViewSwitcher from '@/components/ViewSwitcher.vue'
import ScopeDialog from '@/components/ScopeDialog.vue'
import CalendarDialog from '@/components/CalendarDialog.vue'
import EventSearch from '@/components/EventSearch.vue'
import FeedStatus from '@/components/FeedStatus.vue'
import SubscriptionDialog from '@/components/SubscriptionDialog.vue'
import SubscriptionShareDialog from '@/components/SubscriptionShareDialog.vue'
import HelpView from '@/views/HelpView.vue'
import { useCalendar } from '@/composables/useCalendar'
import { useSubscriptions } from '@/composables/useSubscriptions'
import type { IcsSubscription } from '@/composables/useSubscriptions'
import { useAuth } from '@/composables/useAuth'
import { useI18n } from '@/composables/useI18n'
import { useMessages } from '@opencloud-eu/web-pkg'
import { paddedRange } from '@/services/caldav'
import type { Calendar, CalendarEvent } from '@/services/caldav'
import { DEFAULT_CALENDAR_COLOR } from '@/constants'
import { addDays, formatEventRange } from '@/utils/eventFormat'
import { useEventTooltip } from '@/composables/useEventTooltip'
import { findCalendarByHref } from '@/utils/calendarMatch'
import { useIcsTransfer } from '@/composables/useIcsTransfer'
import { useColorScheme } from '@/composables/useColorScheme'
import { useCalendarRename } from '@/composables/useCalendarRename'
import { useMoveScope } from '@/composables/useMoveScope'
import { useFcEvents } from '@/composables/useFcEvents'
import { getInitialView, getFcLocale } from '@/utils/fcView'
import { describeError, type DescribedError } from '@/utils/errorMessage'

const { t, localeTag } = useI18n()
const helpOpen = ref(false)

const {
  loading,
  error,
  eventsTruncated,
  eventsUnreadable,
  calendars,
  events,
  activeCalendarHref,
  hiddenCalendars,
  toggleCalendar,
  loadCalendars,
  searchEvents,
  invalidateEvents,
  importIcs,
  exportIcs,
  loadEvents,
  createCalendar,
  renameCalendar,
  setCalendarColor,
  deleteCalendar,
  createEvent,
  updateEvent,
  updateInstance,
  updateSeriesFrom,
  moveSeries,
  deleteEvent,
  deleteOccurrence,
  deleteSeriesFrom
} = useCalendar()

// --- subscriptions ---
const { userId, accessToken } = useAuth()
const { showErrorMessage } = useMessages()

const {
  subscriptions,
  subscriptionEvents,
  subscriptionErrors,
  subscriptionsTruncated,
  subscriptionsUnreadable,
  expandFeedsFor,
  fetchingSubscriptions,
  addSubscription,
  removeSubscription,
  toggleSubscription
} = useSubscriptions(
  () => userId.value,
  () => accessToken.value,
  (name, msg) =>
    showErrorMessage({ title: t('Calendar error: %{name}', { name }), desc: msg, timeout: 10000 }),
  (msg) =>
    showErrorMessage({ title: t('Subscriptions could not be saved'), desc: msg, timeout: 10000 })
)

// Anything still on its way into the grid - CalDAV calendars or any feed.
const busy = computed(() => loading.value || fetchingSubscriptions.value.size > 0)

// The sidebar and the event dialog only offer collections that serve VEVENT;
// a VTODO-only task list has no events to show or create.
const eventCalendars = computed(() => calendars.value.filter((c) => c.supportsEvents !== false))

const subscriptionDialogOpen = ref(false)
const sharingSubscription = ref<IcsSubscription | null>(null)

// --- calendar rename state ---
// In its own composable (#77), the array-shaped template ref of #82 with it.
const { renamingHref, renameValue, renameInputRef, startRename, commitRename } = useCalendarRename({
  renameCalendar,
  reportError
})

// --- calendar dialog state ---
/**
 * Jump the grid to a search result and open it.
 *
 * The event is opened from the search result itself rather than looked up in
 * `events`, which only holds what the current view fetched: a result from
 * another month is not in there, and going looking for it would find nothing.
 */
function goToEvent(event: CalendarEvent) {
  fcRef.value?.getApi().gotoDate(event.start)
  openEditEvent(event)
}

// Accessible names that have to carry the item they refer to: a sidebar full of
// buttons all announced as "Delete" tells a screen reader user nothing.
// Interpolated rather than concatenated, so a translation can put the name
// wherever its own grammar needs it.
function labelFor(template: string, name: string): string {
  return t(template).replace('%{name}', name)
}

// --- failure reporting ----------------------------------------------------
// alert() was the only way the app reported a failure: it blocks the page, it
// cannot be styled or translated, and it showed the raw CalDAV string with the
// account path in it.
const failure = ref<DescribedError | null>(null)

function reportError(e: unknown) {
  failure.value = describeError(e, t)
  // Logged in full, with the URL, because that is what makes a bug report
  // useful and the console is not the user's problem.
  console.error(e)
}

const calendarDialogOpen = ref(false)
const editingCalendar = ref<Calendar | null>(null)
const calendarDialogError = ref<string | null>(null)

// Only the events already loaded can be counted, so the delete confirmation
// says "currently holds", not "holds".
const editingCalendarEventCount = computed(() => {
  const href = editingCalendar.value?.href
  if (!href) return 0
  return events.value.filter((e) => e.calendarHref.startsWith(href)).length
})

function closeCalendarDialog() {
  calendarDialogOpen.value = false
  editingCalendar.value = null
  calendarDialogError.value = null
}

// --- ICS import and export -------------------------------------------------
// In its own composable (#77): the view keeps the input and the status line,
// the work behind them moved.
const {
  importInputRef,
  transferBusy,
  transferMessage,
  pickImportFile,
  handleImportFile,
  handleExport
} = useIcsTransfer({ calendars, activeCalendarHref, reload, importIcs, exportIcs })

async function handleCreateCalendar(name: string, color: string) {
  // Same rule as the event dialog: close on success, not before the request.
  saving.value = true
  calendarDialogError.value = null
  try {
    await createCalendar(name, color)
    closeCalendarDialog()
  } catch (e: unknown) {
    calendarDialogError.value = e instanceof Error ? e.message : String(e)
  } finally {
    saving.value = false
  }
}

async function handleSaveCalendar(name: string, color: string) {
  const cal = editingCalendar.value
  // Unreachable for the same reason as the delete below, measured (#223): the
  // dialog emits `save` only when it was given a calendar, and `create`
  // otherwise. Kept as narrowing rather than a non-null assertion.
  if (!cal) return
  saving.value = true
  calendarDialogError.value = null
  try {
    if (name !== cal.displayName) await renameCalendar(cal.href, name)
    if (color !== cal.color) await setCalendarColor(cal.href, color)
    closeCalendarDialog()
  } catch (e: unknown) {
    calendarDialogError.value = e instanceof Error ? e.message : String(e)
  } finally {
    saving.value = false
  }
}

async function handleDeleteCalendar() {
  const cal = editingCalendar.value
  // Unreachable, measured (#186): the dialog only renders its delete button
  // with `v-if="calendar"`, so this handler cannot run without one. Kept as a
  // type narrowing rather than a non-null assertion; no test can cover it.
  if (!cal) return
  saving.value = true
  calendarDialogError.value = null
  try {
    await deleteCalendar(cal.href)
    closeCalendarDialog()
  } catch (e: unknown) {
    calendarDialogError.value = e instanceof Error ? e.message : String(e)
  } finally {
    saving.value = false
  }
}

// --- event dialog state ---
const dialogOpen = ref(false)
// True while the parent request runs: keeps the dialog open and blocks a double submit.
const saving = ref(false)
const editingEvent = ref<CalendarEvent | null>(null)
const pendingStart = ref<Date | null>(null)
const pendingEnd = ref<Date | null>(null)
const pendingAllDay = ref<boolean | null>(null)

function openNewEvent(start?: Date, end?: Date, allDay?: boolean) {
  editingEvent.value = null
  pendingStart.value = start ?? null
  pendingEnd.value = end ?? null
  pendingAllDay.value = allDay ?? null
  dialogOpen.value = true
}

function openEditEvent(event: CalendarEvent) {
  editingEvent.value = event
  pendingStart.value = null
  pendingEnd.value = null
  dialogOpen.value = true
}

// --- FullCalendar event mapping ---
// In its own composable (#77): the colour rule and the read-only rule with it.
const { fcEvents } = useFcEvents({
  events,
  calendars,
  hiddenCalendars,
  subscriptionEvents
})

// --- native control theming ---
// In its own composable (#77), watcher and teardown included.
const { rootEl } = useColorScheme()

// --- hover tooltip ---
// Lives in its own composable: it owns a DOM element outside the component
// tree and the listeners that dismiss it (#77).
const { TOOLTIP_ID, fillTooltip, showTooltip, positionTooltip, positionTooltipAt, hideTooltip } =
  useEventTooltip()

// --- initial view via URL path ---
// Both helpers moved to @/utils/fcView (#77): pure functions of the URL and the
// language, with nothing of the view in them.

// current range being displayed - re-fetch when it changes
let currentRange = { start: new Date(), end: new Date() }

function onDatesSet(info: DatesSetInfo) {
  currentRange = { start: info.start, end: info.end }
  loadEvents(info.start, info.end)
  // Feeds are already downloaded; this only expands the text held for each of
  // them into the new window. Without it a subscription stayed expanded around
  // the moment it was fetched, which hid a daily event older than the
  // per-series cap (#120) - the same defect #115 was for CalDAV.
  expandFeedsFor(paddedRange(info.start, info.end))
}

/**
 * Search, told which dates are on screen.
 *
 * Someone searching while looking at March most likely wants March, and the
 * per-series cap has to be spent somewhere: before #127 it was spent at the
 * oldest edge of the two years the search expands, so a daily series was found
 * only in the past. The range is the grid's own, unpadded - there is no
 * neighbouring month to prefetch for a list of results.
 */
function runSearch(query: string, signal?: AbortSignal) {
  return searchEvents(query, signal, { from: currentRange.start, to: currentRange.end })
}

async function reload() {
  // The refresh button is the user's way out when the server ctag did not move
  // the way it should, so it always discards the cache instead of trusting it.
  invalidateEvents()
  await loadCalendars()
  loadEvents(currentRange.start, currentRange.end)
}

// A near-white event has nothing to show for itself on a light surface, and v7
// paints the chip, the list dot and the block from the single colour the data
// carries. useFcEvents tags those events; each view then needs the outline put
// back on the part it actually draws.
const isPaleEvent = (info: EventDisplayInfo) => info.event.className.includes('cal-event-pale')

const fcRef = ref<InstanceType<typeof FullCalendar> | null>(null)

const calendarOptions = computed<CalendarOptions>(() => ({
  plugins: [dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin, classicTheme],
  // Lands on the calendar root, the "+N more" popover and the floating copy
  // dragged across the grid. The last two are mounted outside this component, so
  // a scoped selector or an ancestor rule would miss them entirely.
  scopeClass: 'cal-fc',
  initialView: getInitialView(),
  locale: getFcLocale(),
  headerToolbar: {
    left: 'prev,next today',
    center: 'title',
    right: 'dayGridMonth,timeGridWeek,timeGridDay,listWeek'
  },
  buttons: {
    listWeek: { text: t('list') }
  },
  dayMaxEvents: true,
  selectable: true,
  editable: true,
  eventResizableFromStart: true,
  events: fcEvents.value,
  select(info: DateSelectInfo) {
    // FC end is exclusive for all-day selections → shift back one day for the dialog
    const end = info.allDay ? addDays(info.end, -1) : info.end
    openNewEvent(info.start, end, info.allDay)
  },
  eventClick(info: EventClickInfo) {
    if (info.event.extendedProps.readonly) return
    const ev = info.event.extendedProps.event as CalendarEvent
    openEditEvent(ev)
  },
  eventDidMount(info: MountInfo<EventDisplayInfo>) {
    const ev = info.event.extendedProps.event as CalendarEvent | undefined
    if (!ev) return

    // Which calendar an event belongs to was carried by its colour alone, which
    // is nothing to a screen reader and not much to anyone who cannot tell two
    // of the palette apart. The accessible name carries it as words.
    const calName = findCalendarByHref(calendars.value, ev.calendarHref)?.displayName
    info.el.setAttribute(
      'aria-label',
      [ev.title, formatEventRange(ev, localeTag()), ev.location, calName].filter(Boolean).join(', ')
    )
    // FullCalendar only makes an event focusable when it is clickable, and a
    // read-only subscription event is not, yet its tooltip is the only way to
    // read it in month view.
    if (!info.el.hasAttribute('tabindex')) info.el.setAttribute('tabindex', '0')
    info.el.setAttribute('aria-describedby', TOOLTIP_ID)

    const show = (position: () => void) => {
      fillTooltip(ev)
      showTooltip()
      position()
    }
    info.el.addEventListener('mouseenter', (e: MouseEvent) =>
      show(() => positionTooltip(e.clientX, e.clientY))
    )
    info.el.addEventListener('mousemove', (e: MouseEvent) => positionTooltip(e.clientX, e.clientY))
    info.el.addEventListener('mouseleave', hideTooltip)
    // The same information for the keyboard, which the mouse-only listeners
    // left with no way to read a truncated title at all.
    info.el.addEventListener('focus', () => show(() => positionTooltipAt(info.el)))
    info.el.addEventListener('blur', hideTooltip)
  },
  eventWillUnmount() {
    // The listeners go away with the element; the shared tooltip does not.
    hideTooltip()
  },
  async eventDrop(info: EventDropInfo) {
    const ev = info.event.extendedProps.event as CalendarEvent
    const updated: CalendarEvent = {
      ...ev,
      start: info.event.start!,
      end: info.event.end ?? new Date(info.event.start!.getTime() + 3600 * 1000),
      allDay: info.event.allDay
    }
    if (ev.seriesUid) {
      promptMoveScope(ev, updated, () => info.revert())
      return
    }
    try {
      await updateEvent(updated)
    } catch (e: unknown) {
      info.revert()
      reportError(e)
    }
  },
  async eventResize(info: EventResizeDoneInfo) {
    const ev = info.event.extendedProps.event as CalendarEvent
    const updated: CalendarEvent = {
      ...ev,
      start: info.event.start!,
      end: info.event.end!,
      allDay: info.event.allDay
    }
    if (ev.seriesUid) {
      promptMoveScope(ev, updated, () => info.revert())
      return
    }
    try {
      await updateEvent(updated)
    } catch (e: unknown) {
      info.revert()
      reportError(e)
    }
  },
  eventClass(info: EventDisplayInfo) {
    const ev = info.event.extendedProps.event as CalendarEvent
    return ev.seriesUid || ev.rrule ? 'cal-event-recurring' : undefined
  },
  // The title itself, in both the grid chip and the list row. The recurrence
  // mark hangs off this and not off the row: the list row is a full-width grid,
  // so an ::after there lands against the far right edge, yards from the text.
  eventTitleClass: 'cal-event-title',
  blockEventClass: (info: EventDisplayInfo) =>
    isPaleEvent(info) ? 'cal-event-pale-block' : undefined,
  listItemEventBeforeClass: (info: EventDisplayInfo) =>
    isPaleEvent(info) ? 'cal-event-pale-dot' : undefined,
  // v7 removed .fc-daygrid-day-number, so the pill on today's date is anchored
  // here instead: this is the element that holds the day number.
  dayCellTopInnerClass: (info: DayCellInfo) => (info.isToday ? 'cal-day-number-today' : undefined),
  // The quiet grey the day cells had in v6. Today is left out on purpose: its
  // tint is painted on this very element, and a background here would bury it.
  dayCellClass: (info: DayCellInfo) =>
    info.isToday ? undefined : info.isOther ? 'cal-day-cell cal-day-other' : 'cal-day-cell',
  // Classic pays for hover, press and the selected view out of one variable, so
  // the selected button is the only one tagged and the stylesheet switches it.
  buttonClass: (info: ButtonInfo) => (info.isSelected ? 'cal-button-selected' : undefined),
  datesSet: onDatesSet,
  height: '100%',
  firstDay: 1, // Monday
  nowIndicator: true,
  eventTimeFormat: {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }
}))

// --- move/resize scope ---
// In its own composable (#77): three answers, three different operations.
const {
  movePrompt,
  moveBusy,
  moveError,
  moveOptions,
  promptMoveScope,
  applyMoveScope,
  cancelMoveScope
} = useMoveScope({
  updateInstance,
  updateSeriesFrom,
  moveSeries,
  loadEvents,
  currentRange: () => currentRange
})

// --- handlers ---
// The dialog stays open until the server confirms: closing it before the await
// discarded what the user had typed whenever the request failed.
async function handleCreate(
  partial: Omit<CalendarEvent, 'uid' | 'calendarHref' | 'etag'> & { calendarHref: string }
) {
  saving.value = true
  try {
    await createEvent(partial, partial.calendarHref)
    dialogOpen.value = false
    if (partial.rrule) {
      // Optimistic update only adds one object - reload to get all expanded occurrences
      loadEvents(currentRange.start, currentRange.end)
    }
  } catch (e: unknown) {
    reportError(e)
  } finally {
    saving.value = false
  }
}

async function handleUpdate(event: CalendarEvent) {
  saving.value = true
  try {
    await updateEvent(event)
    dialogOpen.value = false
  } catch (e: unknown) {
    reportError(e)
  } finally {
    saving.value = false
  }
}

async function handleUpdateInstance(event: CalendarEvent) {
  saving.value = true
  try {
    await updateInstance(event)
    dialogOpen.value = false
  } catch (e: unknown) {
    reportError(e)
  } finally {
    saving.value = false
  }
}

async function handleUpdateFollowing(event: CalendarEvent) {
  saving.value = true
  try {
    await updateSeriesFrom(event)
    dialogOpen.value = false
  } catch (e: unknown) {
    reportError(e)
  } finally {
    saving.value = false
  }
}

async function handleDelete(event: CalendarEvent) {
  saving.value = true
  try {
    await deleteEvent(event)
    dialogOpen.value = false
  } catch (e: unknown) {
    reportError(e)
  } finally {
    saving.value = false
  }
}

async function handleDeleteOccurrence(event: CalendarEvent) {
  saving.value = true
  try {
    await deleteOccurrence(event)
    dialogOpen.value = false
  } catch (e: unknown) {
    reportError(e)
  } finally {
    saving.value = false
  }
}

async function handleDeleteFollowing(event: CalendarEvent) {
  saving.value = true
  try {
    await deleteSeriesFrom(event)
    dialogOpen.value = false
  } catch (e: unknown) {
    reportError(e)
  } finally {
    saving.value = false
  }
}

// reload events when calendars change
watch(calendars, () => {
  if (calendars.value.length) {
    loadEvents(currentRange.start, currentRange.end)
  }
})
</script>

<style scoped>
.calendar-view {
  display: flex;
  height: 100%;
  overflow: hidden;
}

/* ---- Sidebar ---- */
.sidebar {
  width: 220px;
  min-width: 180px;
  border-right: 1px solid var(--oc-role-outline-variant);
  display: flex;
  flex-direction: column;
  padding: 1rem 0.75rem;
  gap: 0.5rem;
  background: var(--oc-role-surface-container-high);
}

.sidebar-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 0.5rem;
}

.sidebar-title {
  font-weight: 600;
  font-size: 0.9rem;
  color: var(--oc-role-on-surface-variant);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.btn-reload {
  padding: 0.25rem 0.5rem;
  border-radius: 4px;
  border: none;
  background: transparent;
  color: var(--oc-role-on-surface-variant);
  cursor: pointer;
  font-size: 1rem;
  line-height: 1;
}

.btn-reload:hover {
  background: var(--oc-role-surface);
}

.btn-reload.spinning {
  animation: spin 0.7s linear infinite;
}

.btn-new-event {
  padding: 0.25rem 0.6rem;
  border-radius: 4px;
  border: none;
  background: var(--oc-role-primary);
  color: var(--oc-role-on-primary, #fff);
  cursor: pointer;
  font-size: 0.85rem;
}

.calendars-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 0.75rem;
}

.calendars-label {
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--oc-role-on-surface-variant);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.btn-cal-edit {
  margin-left: auto;
  background: none;
  border: none;
  cursor: pointer;
  padding: 0 0.15rem;
  font-size: 0.9rem;
  line-height: 1;
  opacity: 0;
  color: var(--oc-role-on-surface-variant, #666);
}

.calendar-list li:hover .btn-cal-edit,
.btn-cal-edit:focus-visible {
  opacity: 1;
}

.btn-cal-transfer {
  background: none;
  border: none;
  cursor: pointer;
  padding: 0 0.2rem;
  font-size: 0.95rem;
  line-height: 1;
  color: var(--oc-role-on-surface-variant, #666);
}

.btn-cal-transfer:hover:not(:disabled) {
  color: var(--oc-role-primary, #0082c9);
}

.btn-cal-transfer:disabled {
  opacity: 0.35;
  cursor: default;
}

/* The file input is driven by the import button, never shown. */
.import-input {
  display: none;
}

.transfer-msg {
  margin: 0 0.75rem 0.5rem;
  font-size: 0.8rem;
  line-height: 1.35;
  color: var(--oc-role-on-surface-variant, #666);
}

.btn-new-cal {
  padding: 0.1rem 0.45rem;
  border-radius: 4px;
  border: 1px solid var(--oc-role-outline-variant, #ccc);
  background: transparent;
  color: var(--oc-role-on-surface);
  cursor: pointer;
  font-size: 1rem;
  line-height: 1.2;
}

.btn-new-cal:hover {
  background: var(--oc-role-surface);
}

.calendar-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.calendar-list li {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.35rem 0.5rem;
  border-radius: 4px;
  cursor: pointer;
  font-size: 0.9rem;
  color: var(--oc-role-on-surface);
}

.calendar-list li:hover,
.calendar-list li.active {
  background: var(--oc-role-surface);
}

.cal-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex-shrink: 0;
  /* A hairline in the outline token keeps a white or near-white dot visible on
     the light sidebar; on saturated colours it is barely perceptible. */
  box-shadow: inset 0 0 0 1px var(--oc-role-outline-variant, #d0d0d0);
}

.sub-name {
  cursor: pointer;
}

.sub-name:hover {
  text-decoration: underline;
}

/* A button now, so it is reachable by keyboard. Reset to what the span looked
   like, except for the focus ring, which is the point of the change. */
.truncation-notice {
  margin: 0 var(--oc-space-medium, 1rem) var(--oc-space-small, 0.5rem);
  padding: var(--oc-space-small, 0.5rem) var(--oc-space-medium, 1rem);
  border-radius: 4px;
  font-size: 0.9rem;
  /* Warning rather than error: incomplete, not broken. The fallbacks matter
     because these roles are only defined inside the host application. */
  background: var(--oc-role-warning-container, #fff4e0);
  color: var(--oc-role-on-warning-container, #5c3d00);
  border: 1px solid var(--oc-role-warning, #e8a33d);
}

.failure-notice {
  position: fixed;
  right: 1rem;
  bottom: 1rem;
  z-index: 1100;
  max-width: min(32rem, calc(100vw - 2rem));
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
  padding: 0.75rem 0.9rem;
  border-radius: 6px;
  background: var(--oc-role-error-container, #fde8e7);
  color: var(--oc-role-on-error-container, #5c1a18);
  border: 1px solid var(--oc-role-error, #e9322d);
  box-shadow: 0 4px 24px rgba(0, 0, 0, 0.25);
}

.failure-text {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  font-size: 0.9rem;
  line-height: 1.35;
}

.failure-text small {
  opacity: 0.8;
  font-size: 0.78rem;
  word-break: break-word;
}

.failure-dismiss {
  background: none;
  border: none;
  cursor: pointer;
  font-size: 1.2rem;
  line-height: 1;
  color: inherit;
  padding: 0 0.1rem;
}

.cal-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  background: none;
  border: none;
  padding: 0;
  margin: 0;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.cal-name:focus-visible {
  outline: 2px solid var(--oc-role-primary, #0082c9);
  outline-offset: 1px;
  border-radius: 2px;
}

.cal-rename-input {
  flex: 1;
  font-size: 0.9rem;
  padding: 0 2px;
  border: 1px solid var(--oc-role-primary);
  border-radius: 3px;
  background: var(--oc-role-surface);
  color: var(--oc-role-on-surface);
  outline: none;
  min-width: 0;
}

.btn-sub-remove {
  margin-left: auto;
  background: none;
  border: none;
  color: var(--oc-role-on-surface-variant);
  cursor: pointer;
  font-size: 1rem;
  line-height: 1;
  padding: 0 2px;
  opacity: 0;
  transition: opacity 0.15s;
}

.calendar-list li:hover .btn-sub-remove {
  opacity: 1;
}

/* ---- Main area ---- */
.calendar-main {
  /* Anchor for the loading bar and the overlay - without this they attach to
     whichever ancestor happens to be positioned. */
  position: relative;
  flex: 1;
  min-width: 0;
  padding: 0.75rem;
  overflow: hidden;
}

/* Indeterminate bar along the top edge: a primary-coloured segment sweeping
   over a faint track. Sits above the toolbar, takes no layout space. */
.loading-bar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  z-index: 11;
  pointer-events: none;
  background: color-mix(in srgb, var(--oc-role-primary, #0082c9) 20%, transparent);
  overflow: hidden;
}
.loading-bar::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  width: 35%;
  background: var(--oc-role-primary, #0082c9);
  border-radius: 2px;
  animation: sweep 1.2s ease-in-out infinite;
}
@keyframes sweep {
  from {
    left: -35%;
  }
  to {
    left: 100%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .loading-bar::after {
    animation: none;
    width: 100%;
    left: 0;
    opacity: 0.6;
  }
}

.loading-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 10;
  pointer-events: none;
}

.spinner {
  width: 40px;
  height: 40px;
  border: 3px solid var(--oc-role-outline-variant, #d0d0d0);
  border-top-color: var(--oc-role-primary, #0082c9);
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.error-msg {
  color: var(--oc-role-error);
  font-size: 0.8rem;
}

.sidebar-footer {
  margin-top: auto;
  padding-top: 0.5rem;
}

.help-link {
  font-size: 0.8rem;
  color: var(--oc-role-on-surface-variant);
  opacity: 0.7;
  background: none;
  border: none;
  cursor: pointer;
  padding: 0;
  font-family: inherit;
}

.help-link:hover {
  opacity: 1;
  text-decoration: underline;
}
</style>

<!-- Not scoped: the tooltip is mounted on <body>, outside this component's subtree. -->
<style>
/* ---- FullCalendar, driven by the OpenCloud role tokens ---------------------

   v7 names its own elements with hashed classes (.fc-2q, .fc-classic-0Bj), so
   the twenty-five :deep(.fc-*) rules that used to live here have nothing left to
   select. What they did is done through the theme's palette instead, declared on
   `scopeClass` rather than :root so it stays this calendar's business - and so
   the "+N more" popover and the copy dragged across the grid, both mounted on
   <body>, inherit it as well.

   Only the values the app actually cares about are overridden; the stock palette
   is imported and supplies the rest. */
.cal-fc {
  /* Neutral fills, by weight: faint is the resting day cell and the list's
     hover, muted its hover, strong the heaviest the theme reaches for. */
  --fc-classic-background: var(--oc-role-surface);
  --fc-classic-faint: var(--oc-role-surface-container, #f9f9f9);
  --fc-classic-muted: var(--oc-role-surface-container-high, #f0f0f0);
  --fc-classic-strong: var(--oc-role-surface-container-highest, #e8e8e8);

  /* Text. Classic declares its own colour on the inner parts, so leaving these
     unset would not inherit the app's - it would show the theme's near-black on
     the dark surface. */
  --fc-classic-foreground: var(--oc-role-on-surface);
  --fc-classic-muted-foreground: var(--oc-role-on-surface-variant);
  --fc-classic-faint-foreground: var(--oc-role-on-surface-variant);

  /* Grid lines */
  --fc-classic-border: var(--oc-role-outline-variant, #d0d0d0);
  --fc-classic-strong-border: var(--oc-role-outline, #b0b0b0);

  /* Accents. The event colour is a per-calendar value the data supplies, so what
     is set here is only the fallback for an event that arrives without one. */
  --fc-classic-primary: var(--oc-role-primary, #0082c9);
  --fc-classic-primary-foreground: var(--oc-role-on-primary, #fff);
  --fc-classic-event: var(--oc-role-primary, #0082c9);
  --fc-classic-event-contrast: var(--oc-role-on-primary, #fff);
  --fc-classic-now: var(--oc-role-error, #ef4444);
  --fc-classic-highlight: color-mix(in srgb, var(--oc-role-primary, #0082c9) 24%, transparent);
  --fc-classic-today: color-mix(in srgb, var(--oc-role-primary, #0082c9) 14%, transparent);

  /* Buttons. v6 had a quiet surface at rest and primary on the selected view
     only. Classic spends one pair of variables on hover, press and selected
     alike, so the quiet value is the base here and .cal-button-selected below
     switches just the one button that should read as chosen. */
  --fc-classic-button: var(--oc-role-surface-container-high, #f0f0f0);
  --fc-classic-button-border: var(--oc-role-outline-variant, #d0d0d0);
  --fc-classic-button-foreground: var(--oc-role-on-surface);
  --fc-classic-button-strong: var(--oc-role-surface);
  --fc-classic-button-strong-border: var(--oc-role-outline, #b0b0b0);
  --fc-classic-button-outline: var(--oc-role-primary, #0082c9);

  /* The title heads a panel inside Web, not a page of its own. */
  --fc-classic-toolbar-title-font-size: 1.1rem;
}

.cal-fc .cal-button-selected {
  --fc-classic-button-strong: var(--oc-role-primary, #0082c9);
  --fc-classic-button-strong-border: var(--oc-role-primary, #0082c9);
  --fc-classic-button-foreground: var(--oc-role-on-primary, #fff);
}

/* A wash of primary over the cell is all the tint can be - any stronger and the
   event chips sitting on it lose contrast - and that is too little to pick out
   of a 42-cell grid at a glance, in either theme. The date itself therefore
   carries the marker: a filled pill in primary, paired with --oc-role-on-primary
   because the dark theme's primary is a light blue that white digits vanish
   into. In v6 this hung off .fc-daygrid-day-number; v7 has no such class, so the
   element is tagged through dayCellTopInnerClass instead. */
.cal-fc .cal-day-number-today {
  min-width: 1.7em;
  padding: 0.1em 0.4em;
  border-radius: 999px;
  text-align: center;
  background: var(--oc-role-primary, #0082c9);
  color: var(--oc-role-on-primary, #fff);
  font-weight: 700;
}

/* Recurring event indicator, hung off the title in both the grid chip and the
   list row. */
.cal-fc .cal-event-recurring .cal-event-title::after {
  content: ' ↻';
  font-size: 0.8em;
  opacity: 0.75;
}

/* The near-white case, per view. In the grid the chip is a filled block that
   needs an edge; in the list the colour is a dot drawn as a 4px ring, so the
   ring itself is what has to be recoloured - putting a border on the row would
   draw a box around the text instead. */
.cal-fc .cal-event-pale-block {
  border: 1px solid var(--oc-role-outline, #b0b0b0);
}

.cal-fc .cal-event-pale-dot {
  border-color: var(--oc-role-outline, #b0b0b0);
}

/* The day cells carried a quiet grey in v6 and the days spilling in from the
   neighbouring months were dimmed. Classic leaves both to the page background. */
.cal-fc .cal-day-cell {
  background: var(--oc-role-surface-container, #f9f9f9);
}

.cal-fc .cal-day-cell:hover {
  background: var(--oc-role-surface-container-high, #f0f0f0);
}

.cal-fc .cal-day-other {
  background: var(--oc-role-surface-container-high, #f3f3f3);
  opacity: 0.6;
}

.calendar-event-tooltip {
  position: fixed;
  /* Above FullCalendar's "+N more" popover, which injects z-index: 9999 at
     runtime - the tooltip is useless if it renders behind the very list the
     user opened to read the entries. */
  z-index: 10000;
  max-width: 320px;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--oc-role-outline-variant, #ddd);
  background: var(--oc-role-surface, #fff);
  color: var(--oc-role-on-surface, #222);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.22);
  font-size: 0.82rem;
  line-height: 1.35;
  pointer-events: none;
  overflow-wrap: anywhere;
}

.calendar-event-tooltip[hidden] {
  display: none;
}

.calendar-event-tooltip .tt-title {
  font-weight: 600;
  margin-bottom: 2px;
}

.calendar-event-tooltip .tt-time {
  opacity: 0.75;
}

.calendar-event-tooltip .tt-location {
  margin-top: 4px;
}

.calendar-event-tooltip .tt-location::before {
  content: '📍 ';
}

.calendar-event-tooltip .tt-desc {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--oc-role-outline-variant, #e5e5e5);
  white-space: pre-wrap;
  opacity: 0.9;
}
</style>
