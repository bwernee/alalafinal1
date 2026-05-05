/**
 * VIDEO MEMORIES PAGE
 * 
 * Displays and manages the user's video memories.
 * Videos are uploaded to Cloudinary (cloud storage) and metadata is stored in Firebase.
 * 
 * FLOW:
 * 1. Page loads → subscribe to Firebase for the video list
 * 2. Firebase returns video metadata (URLs, titles, thumbnails)
 * 3. Videos are displayed in a scrollable gallery grid
 * 4. The user can add/edit/delete videos
 * 5. Cloudinary stores the actual video files
 * 
 * STORAGE ARCHITECTURE:
 * - Cloudinary: stores the actual video files and generates thumbnails
 * - Firebase Firestore: stores metadata (id, title, videoUrl, thumbnailUrl, etc.)
 */

import {
  AfterViewInit,
  ChangeDetectorRef,
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  QueryList,
  ViewChild,
  ViewChildren,
  NgZone,
} from '@angular/core';
import { AlertController, LoadingController, Platform, ToastController } from '@ionic/angular';
import { ModalController } from '@ionic/angular';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Capacitor } from '@capacitor/core';
import { FirebaseService } from '../../services/firebase.service';
import { MediaService } from '../../services/media.service';
import { ConfirmService } from '../../services/confirm.service';
import { Location } from '@angular/common';
import { ConfirmModalComponent } from '../../shared/confirm-modal/confirm-modal.component';
import { CloudinaryService } from '../../services/cloudinary.service';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPE DEFINITIONS
// ═══════════════════════════════════════════════════════════════════════════════

/** Video metadata structure */
interface VideoMeta {
  id: string;
  path: string;
  label?: string;
  createdAt: number;
  poster?: string;
  thumbnail?: string;
  thumb?: string;
}

/** Video with a playable source URL */
interface VideoView extends VideoMeta {
  src: string;
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT
// ═══════════════════════════════════════════════════════════════════════════════

@Component({
  selector: 'app-video-memories',
  templateUrl: './video-memories.page.html',
  styleUrls: ['./video-memories.page.scss'],
  standalone: false,
})
export class VideoMemoriesPage implements OnInit, AfterViewInit, OnDestroy {
  private static readonly MAX_VIDEO_SECONDS = 60;
  /** Recommended limit for 60s @ 720p: 60MB. */
  private static readonly MAX_VIDEO_BYTES = 60 * 1024 * 1024;
  /** 720p cap (accept portrait too): max dimension 1280 and min dimension 720. */
  private static readonly MAX_VIDEO_LONG_EDGE = 1280;
  private static readonly MAX_VIDEO_SHORT_EDGE = 720;
  
  // ─────────────────────────────────────────────────────────────────────────────
  // VIEW CHILDREN (DOM references)
  // ─────────────────────────────────────────────────────────────────────────────
  
  @ViewChild('cameraInput') cameraInput!: ElementRef<HTMLInputElement>;
  @ViewChild('galleryInput') galleryInput!: ElementRef<HTMLInputElement>;
  @ViewChild('reels') reelsEl?: ElementRef<HTMLElement>;
  @ViewChildren('vidRef') vidRefs!: QueryList<ElementRef<HTMLVideoElement>>;
  @ViewChild('detailVideoRef') detailVideoRef!: ElementRef<HTMLVideoElement>;
  @ViewChildren('reelVideo') reelVideoRefs!: QueryList<ElementRef<HTMLVideoElement>>;
  @ViewChildren('thumbVideo') thumbVideoRefs!: QueryList<ElementRef<HTMLVideoElement>>;

  // 1-second muted looping preview for gallery thumbnails (only when visible).
  private thumbPreviewObserver?: IntersectionObserver;
  private thumbPreviewTimerByEl: WeakMap<HTMLVideoElement, number> = new WeakMap();

  // ─────────────────────────────────────────────────────────────────────────────
  // UI STATE
  // ─────────────────────────────────────────────────────────────────────────────
  
  /** Whether patient mode is enabled (hides some controls) */
  isPatientMode = false;

  /** Loading state for initial subscription fetch */
  isLoading = true;

  /** Controls the "Add Video" popup (custom modal like Patients Dashboard). */
  showAddMenuModal = false;
  
  /** Listener for patient mode changes */
  private patientModeListener?: (e: any) => void;

  // ─────────────────────────────────────────────────────────────────────────────
  // VIDEO DATA
  // ─────────────────────────────────────────────────────────────────────────────
  
  /** All videos from Firebase */
  videos: VideoView[] = [];
  
  /** Videos formatted for display (includes loop padding) */
  displayVideos: VideoView[] = [];
  
  /** Progress state per video (current time, duration) */
  progress: Array<{ current: number; duration: number }> = [];

  // ─────────────────────────────────────────────────────────────────────────────
  // EDIT STATE
  // ─────────────────────────────────────────────────────────────────────────────
  
  /** Index of the video being edited (null if none) */
  editingIndex: number | null = null;
  
  /** Current edit label value */
  editLabel = '';
  
  /** Expanded title index (used in patient mode) */
  private expandedTitleIndex: number | null = null;

  // ─────────────────────────────────────────────────────────────────────────────
  // SCROLL STATE (for the infinite-loop effect)
  // ─────────────────────────────────────────────────────────────────────────────
  
  private cancelPressed = false;
  private scrollEndTimer: any = null;
  private isJumping = false;
  private currentDisplayIndex = 0;

  // ─────────────────────────────────────────────────────────────────────────────
  // SYNC STATE
  // ─────────────────────────────────────────────────────────────────────────────
  
  /** Interval para sa periodic refresh */
  private syncInterval: any = null;
  
  /** Timestamp sa last sync */
  private lastSyncTime = 0;
  
  /** Firebase subscription cleanup function */
  private videosUnsub?: any;

  // ─────────────────────────────────────────────────────────────────────────────
  // DETAIL MODAL STATE
  // ─────────────────────────────────────────────────────────────────────────────
  
  /** Whether the detail modal is visible */
  showDetailModal = false;
  
  /** Karon nga gipili nga video para sa detail view */
  selectedVideo: VideoView | null = null;
  
  /** Index sa gipili nga video */
  selectedVideoIndex = -1;

  // Reels viewer state
  showReels = false;
  reelsActiveIndex = 0;
  private reelsMuted = false;
  showReelsMenu = false;
  reelsActiveCurrent = 0;
  reelsActiveDuration = 0;
  private reelsSnapTimer: any = null;
  private isSnappingReels = false;
  reelsIsRenaming = false;
  reelsRenameValue = '';
  
  /** Whether the detail video is currently playing */
  isDetailVideoPlaying = false;
  
  /** Karon nga playback time sa detail modal */
  detailVideoCurrent = 0;
  
  /** Total duration sa video sa detail modal */
  detailVideoDuration = 0;

  // ─────────────────────────────────────────────────────────────────────────────
  // SELECTION MODE (bulk delete)
  // ─────────────────────────────────────────────────────────────────────────────
  
  /** Whether selection mode is active */
  isSelectionMode = false;
  
  /** Set of selected video IDs */
  selectedVideos: Set<string> = new Set();
  showHeaderMenuModal = false;
  showSelectOneActionsModal = false;
  private selectOneVideoId: string | null = null;

  // ─────────────────────────────────────────────────────────────────────────────
  // EDIT MODAL STATE
  // ─────────────────────────────────────────────────────────────────────────────
  
  /** Whether the edit modal is visible */
  showEditModal = false;
  
  /** Title being edited */
  editVideoTitle = '';
  
  /** Video being edited */
  videoBeingEdited: VideoView | null = null;

  // ─────────────────────────────────────────────────────────────────────────────
  // PLACEHOLDER IMAGE (for videos without a thumbnail)
  // ─────────────────────────────────────────────────────────────────────────────
  
  readonly placeholderDataUrl: string = 'data:image/svg+xml;utf8,' + encodeURIComponent(`
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 9" width="160" height="90">
      <defs>
        <linearGradient id="g" x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stop-color="#f3ecff"/>
          <stop offset="1" stop-color="#fff7fb"/>
        </linearGradient>
      </defs>
      <rect width="16" height="9" fill="url(#g)" />
      <rect x="0.5" y="0.5" width="15" height="8" rx="1" ry="1" fill="none" stroke="rgba(126,71,152,0.25)"/>
      <circle cx="8" cy="4.5" r="3" fill="rgba(126,71,152,0.10)" />
      <polygon points="7,3.4 7,5.6 9.5,4.5" fill="rgba(126,71,152,0.85)" />
    </svg>
  `);

  constructor(
    private _plt: Platform,
    private cdr: ChangeDetectorRef,
    private zone: NgZone,
    private alertCtrl: AlertController,
    private loadingCtrl: LoadingController,
    private modalCtrl: ModalController,
    private firebaseService: FirebaseService,
    private cloudinaryService: CloudinaryService,
    private mediaService: MediaService,
    private location: Location,
    private toastCtrl: ToastController,
    private confirmService: ConfirmService,
  ) {}

  openHeaderMenu(ev?: Event) {
    try { ev?.stopPropagation(); } catch {}
    this.showHeaderMenuModal = true;
    this.cdr.detectChanges();
  }

  closeHeaderMenu() {
    this.showHeaderMenuModal = false;
    this.cdr.detectChanges();
  }

  onHeaderSelectOne() {
    this.closeHeaderMenu();
    // Enter selection mode to let the user pick one video.
    if (!this.isSelectionMode) this.toggleSelectionMode();
    this.selectedVideos.clear();
    this.selectOneVideoId = null;
    this.cdr.detectChanges();
  }

  async onHeaderSelectAll(): Promise<void> {
    this.closeHeaderMenu();
    if (!this.isSelectionMode) this.toggleSelectionMode();
    this.selectedVideos.clear();
    this.selectOneVideoId = null;
    this.showSelectOneActionsModal = false;
    this.selectAllVideos();

    // Prompt delete immediately (requested: delete all together).
    await this.deleteSelectedVideos();

    // If user cancelled, leave clean state (no delete button visible in UI).
    if (this.isSelectionMode && this.selectedVideos.size > 0) {
      this.selectedVideos.clear();
      this.isSelectionMode = false;
      this.cdr.detectChanges();
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // LIFECYCLE HOOKS
  // ═══════════════════════════════════════════════════════════════════════════════

  async ngOnInit() {
    // Load patient mode from storage
    this.syncPatientMode();
    
    // Listen for patient mode changes
    this.patientModeListener = (e: any) => {
      this.zone.run(() => {
        this.isPatientMode = !!e?.detail;
        this.cdr.detectChanges();
      });
    };
    window.addEventListener('patientMode-changed', this.patientModeListener);
    
    // Listen for video events
    window.addEventListener('video-added', this.onVideoAdded as any);
    window.addEventListener('videos-synced', this.onVideosSynced as any);
    window.addEventListener('video-deleted-universal', this.onVideoDeletedUniversal as any);
    
    // Wait for Firebase Auth to initialize, then load videos
    const currentUser = await this.firebaseService.waitForAuthInit(15000);
    if (currentUser) {
      this.attachVideosSubscription();
    } else {
      console.warn('User not authenticated, skipping video setup');
      this.videos = [];
      this.rebuildDisplay();
      this.prepareProgress();
      this.isLoading = false;
      this.cdr.detectChanges();
    }
    
    // Initial UI setup
    this.rebuildDisplay();
    this.prepareProgress();
  }

  ngAfterViewInit(): void {
    // Configure video elements for autoplay loop
    this.vidRefs.forEach(ref => {
      const v = ref.nativeElement;
      v.muted = true;
      v.loop = true;
      v.addEventListener('ended', () => { 
        v.currentTime = 0; 
        v.play().catch(() => {}); 
      });
    });

    this.setupThumbPreviewObserver();

    // Jump to the first video
    setTimeout(() => {
      const startDisplay = this.videos.length > 1 ? 1 : 0;
      this.jumpToPage(startDisplay);
    }, 0);
  }

  ionViewWillEnter() {
    this.syncPatientMode();
    this.cdr.detectChanges();
  }

  ngOnDestroy(): void {
    // Remove event listeners
    if (this.patientModeListener) {
      window.removeEventListener('patientMode-changed', this.patientModeListener);
    }
    window.removeEventListener('video-added', this.onVideoAdded as any);
    window.removeEventListener('videos-synced', this.onVideosSynced as any);
    window.removeEventListener('video-deleted-universal', this.onVideoDeletedUniversal as any);
    
    // Clean up subscriptions
    this.detachVideosSubscription();
    this.stopPeriodicSync();

    this.teardownThumbPreviewObserver();
  }

  private setupThumbPreviewObserver(): void {
    this.teardownThumbPreviewObserver();
    try {
      this.thumbPreviewObserver = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            const el = e.target as HTMLVideoElement;
            if (e.isIntersecting) this.startThumbPreview(el);
            else this.stopThumbPreview(el);
          }
        },
        {
          root: null,
          threshold: 0.65,
        }
      );

      const observeAll = () => {
        try {
          this.thumbVideoRefs?.forEach((r) => this.thumbPreviewObserver?.observe(r.nativeElement));
        } catch {}
      };

      observeAll();
      this.thumbVideoRefs?.changes?.subscribe(() => observeAll());
    } catch {
      // If IntersectionObserver isn't available, do nothing (poster will still show).
      this.thumbPreviewObserver = undefined;
    }
  }

  private teardownThumbPreviewObserver(): void {
    try {
      this.thumbPreviewObserver?.disconnect();
    } catch {}
    this.thumbPreviewObserver = undefined;
  }

  onThumbVideoLoaded(ev: Event): void {
    // If the element is already visible, the observer will start it.
    // If the observer isn't supported, we can still try to start a preview once.
    const el = ev?.target as HTMLVideoElement | null;
    if (!el) return;
    if (!this.thumbPreviewObserver) this.startThumbPreview(el);
  }

  private startThumbPreview(el: HTMLVideoElement): void {
    if (!el) return;
    if (this.thumbPreviewTimerByEl.has(el)) return; // already running

    try {
      el.muted = true;
      el.loop = false;
      el.playsInline = true;
      el.controls = false;

      // Start a bit forward to avoid black first-frame on many videos.
      const kick = () => {
        try {
          if (!Number.isFinite(el.currentTime) || el.currentTime < 0.05) el.currentTime = 0.15;
        } catch {}
        el.play().catch(() => {});
      };

      kick();

      const timer = window.setInterval(() => {
        try {
          if (el.paused) el.play().catch(() => {});
          if (el.currentTime >= 1.0) {
            el.currentTime = 0.15;
            el.play().catch(() => {});
          }
        } catch {
          /* ignore */
        }
      }, 200);

      this.thumbPreviewTimerByEl.set(el, timer);
    } catch {}
  }

  private stopThumbPreview(el: HTMLVideoElement): void {
    const t = this.thumbPreviewTimerByEl.get(el);
    if (t) {
      try { clearInterval(t); } catch {}
      this.thumbPreviewTimerByEl.delete(el);
    }
    try {
      el.pause();
      el.currentTime = 0.15;
    } catch {}
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // PATIENT MODE
  // ═══════════════════════════════════════════════════════════════════════════════

  /** Load patient mode from storage */
  private syncPatientMode() {
    this.isPatientMode = localStorage.getItem('patientMode') === 'true';
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // VIDEO SUBSCRIPTION (Firebase)
  // ═══════════════════════════════════════════════════════════════════════════════

  /** Subscribe to Firebase videos for real-time updates */
  private attachVideosSubscription() {
    try {
      this.detachVideosSubscription();
      
      const currentUser = this.firebaseService.getCurrentUser();
      if (!currentUser) {
        console.warn('No authenticated user, skipping video subscription');
        this.videos = [];
        this.rebuildDisplay();
        this.prepareProgress();
        this.isLoading = false;
        this.cdr.detectChanges();
        return;
      }
      
      // Subscribe to video changes
      this.videosUnsub = this.firebaseService.subscribeToVideos((items: any[]) => {
        this.updateVideosSmoothly(items || []);
        this.isLoading = false;
        this.cdr.detectChanges();
      });
    } catch (error) {
      console.error('Failed to subscribe to Firebase videos:', error);
      this.videos = [];
      this.rebuildDisplay();
      this.prepareProgress();
      this.isLoading = false;
      this.cdr.detectChanges();
    }
  }

  /** Unsubscribe from Firebase videos */
  private detachVideosSubscription() {
    try { 
      if (this.videosUnsub) this.videosUnsub(); 
    } catch {}
    this.videosUnsub = undefined;
  }

  /**
   * Smoothly update the videos list (only when data actually changes).
   * Maps Firebase data into the local `VideoView` format.
   */
  private updateVideosSmoothly(newVideos: any[]) {
    try {
      // Map Firebase data into `VideoView` objects
      const firebaseVideos: VideoView[] = newVideos.map((v: any) => ({
        id: v.id,
        path: '',
        label: v.label || v.title || v.name,
        createdAt: v.createdAt || v.timestamp || Date.now(),
        src: v.downloadURL || v.videoURL || v.videoUrl || v.video || v.src || v.url,
        poster: this.resolvePosterUrl(v)
      }));

      // Check if the list actually changed
      const videosChanged = this.haveVideosChanged(this.videos, firebaseVideos);
      if (!videosChanged) return;

      // Update the list (sorted newest-first)
      this.videos = firebaseVideos.sort((a, b) => b.createdAt - a.createdAt);
      
      // Rebuild the display list
      this.rebuildDisplay();
      this.prepareProgress();
      
      // Update the UI
      requestAnimationFrame(() => {
        this.cdr.detectChanges();
        this.generateThumbnailsForVideos();
      });
      
    } catch (error) {
      console.error('Error during smooth video update:', error);
    }
  }

  private resolvePosterUrl(v: any): string | undefined {
    const raw = v?.thumbnailUrl || v?.thumbnail || v?.thumb || v?.poster;
    const pub = v?.cloudinaryPublicId;
    // If stored thumbnail is missing or mistakenly points to the mp4, derive a proper first-frame thumb.
    if ((!raw || String(raw).toLowerCase().includes('/video/upload/')) && pub) {
      return this.cloudinaryService.getVideoThumbnail(pub, { so: 0, width: 480, crop: 'scale', quality: 'auto', format: 'jpg' });
    }
    return raw || undefined;
  }

  /** Check whether the videos list has changed */
  private haveVideosChanged(oldVideos: VideoView[], newVideos: VideoView[]): boolean {
    if (oldVideos.length !== newVideos.length) return true;
    
    for (let i = 0; i < oldVideos.length; i++) {
      if (oldVideos[i].id !== newVideos[i].id || 
          oldVideos[i].src !== newVideos[i].src || 
          oldVideos[i].label !== newVideos[i].label) {
        return true;
      }
    }
    return false;
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // PERIODIC REFRESH
  // ═══════════════════════════════════════════════════════════════════════════════

  /** Start periodic refresh (deprecated - Firestore snapshot is realtime). */
  private startPeriodicRefresh() {
    // Intentionally disabled: onSnapshot already keeps videos up-to-date.
    this.stopPeriodicSync();
  }

  /** Stop periodic refresh */
  private stopPeriodicSync() {
    if (this.syncInterval) {
      clearInterval(this.syncInterval);
      this.syncInterval = null;
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // MANUAL REFRESH/SYNC
  // ═══════════════════════════════════════════════════════════════════════════════

  /** Manually refresh videos */
  async refreshVideos() {
    try {
      const toast = await this.toastCtrl.create({
        message: 'Refreshing videos...',
        duration: 2000,
        position: 'bottom'
      });
      await toast.present();
      
      this.attachVideosSubscription();
      
      const successToast = await this.toastCtrl.create({
        message: 'Videos refreshed!',
        duration: 2000,
        position: 'bottom',
        color: 'success'
      });
      await successToast.present();
    } catch (error) {
      console.error('Refresh failed:', error);
      await this.toast('Refresh failed. Please try again.', 'danger');
    }
  }

  /** Sync videos with Cloudinary */
  async manualSyncVideos() {
    try {
      const toast = await this.toastCtrl.create({
        message: 'Syncing videos with Cloudinary...',
        duration: 2000,
        position: 'bottom'
      });
      await toast.present();
      
      const result = await this.firebaseService.syncVideosWithCloudinary();
      await this.firebaseService.syncDeletionsFromCloudinary();
      
      if (result.added > 0 || result.updated > 0 || result.deleted > 0) {
        await this.showSyncNotification(result);
        setTimeout(() => this.attachVideosSubscription(), 1000);
      } else {
        await this.toast('All videos are already synchronized', 'success');
      }
    } catch (error) {
      console.error('Manual sync failed:', error);
      await this.toast('Sync failed. Please try again.', 'danger');
    }
  }

  /** Show a sync result notification */
  private async showSyncNotification(syncResult: { added: number; updated: number; deleted: number }) {
    const message = `Sync complete: ${syncResult.added} added, ${syncResult.updated} updated, ${syncResult.deleted} deleted`;
    await this.toast(message, 'success');
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // DISPLAY HELPERS
  // ═══════════════════════════════════════════════════════════════════════════════

  /** Rebuild the display list (adds padding for an infinite-loop effect) */
  private rebuildDisplay() {
    if (this.videos.length <= 1) {
      this.displayVideos = this.videos.slice();
    } else {
      // Put the last video at the start and the first at the end for seamless looping
      const first = this.videos[0];
      const last = this.videos[this.videos.length - 1];
      this.displayVideos = [last, ...this.videos, first];
    }
    this.cdr.detectChanges();
  }

  /** Convert a display index into the real video index */
  realIndex(displayIndex: number): number {
    const n = this.videos.length;
    if (n <= 1) return Math.max(0, Math.min(displayIndex, n - 1));
    if (displayIndex === 0) return n - 1;       // First display item = last video
    if (displayIndex === n + 1) return 0;       // Last display item = first video
    return displayIndex - 1;                     // Normal mapping
  }

  /** Prepare the progress array for all videos */
  private prepareProgress() {
    this.progress = this.videos.map(() => ({ current: 0, duration: 0 }));
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // SCROLL HANDLING (para sa reels-style viewing)
  // ═══════════════════════════════════════════════════════════════════════════════

  /** Handle scroll events */
  onScroll(event: any): void {}

  /** Get reels container height */
  private reelsHeight(): number {
    return this.reelsEl?.nativeElement.clientHeight || 0;
  }

  /** Handle scroll end */
  onReelsScroll() {
    if (this.isJumping) return;
    if (this.scrollEndTimer) clearTimeout(this.scrollEndTimer);
    this.scrollEndTimer = setTimeout(() => this.onScrollSettled(), 120);
  }

  /** Handle when scrolling settles (snap to a page) */
  private onScrollSettled() {
    const el = this.reelsEl?.nativeElement;
    if (!el) return;
    const h = this.reelsHeight();
    if (h <= 0) return;

    const page = Math.round(el.scrollTop / h);
    const n = this.videos.length;

    if (n > 1) {
      // Handle infinite-loop wrapping
      if (page === 0) { this.jumpToPage(n); return; }
      if (page === n + 1) { this.jumpToPage(1); return; }
    }

    this.currentDisplayIndex = page;
    this.autoplayVisible(page);
  }

  /** Jump to a specific page (instant, no animation) */
  private jumpToPage(page: number) {
    const el = this.reelsEl?.nativeElement;
    const h = this.reelsHeight();
    if (!el || h <= 0) return;
    
    this.isJumping = true;
    el.scrollTo({ top: page * h, behavior: 'auto' });
    this.currentDisplayIndex = page;
    this.autoplayVisible(page);
    
    setTimeout(() => { this.isJumping = false; }, 0);
  }

  /** Autoplay the visible video and pause the others */
  private autoplayVisible(displayIndex: number) {
    this.vidRefs?.forEach((ref, i) => {
      const v = ref.nativeElement;
      if (i === displayIndex) v.play().catch(() => {});
      else v.pause();
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // VIDEO UPLOAD
  // ═══════════════════════════════════════════════════════════════════════════════

  /** Open the add-video menu */
  async openAddMenu() {
    if (this.isPatientMode) return;
    this.showAddMenuModal = true;
    this.cdr.detectChanges();
  }

  closeAddMenu() {
    this.showAddMenuModal = false;
    this.cdr.detectChanges();
  }

  onAddMenuPick(which: 'camera' | 'gallery') {
    if (this.isPatientMode) return;
    this.closeAddMenu();

    // Defer clicks so the modal has time to close.
    requestAnimationFrame(() => {
      if (which === 'camera') this.cameraInput?.nativeElement?.click();
      if (which === 'gallery') void this.selectVideoFromGallery();
    });
  }

  /** Handle file input selection */
  async onFilePicked(event: Event, _source: 'camera' | 'gallery') {
    const input = event.target as HTMLInputElement;
    if (!input.files || !input.files.length) return;

    const file = input.files[0];

    const ok = await this.validateVideoFile(file);
    if (!ok) {
      input.value = '';
      return;
    }
    
    // Prompt for a video name
    const suggested = (file.name || '').replace(/\.[^.]+$/, '');
    const label = await this.promptForName('Enter a video name (optional)', suggested);

    try {
      // Upload the video (with spinner)
      const loading = await this.loadingCtrl.create({ message: 'Uploading video...' });
      await loading.present();
      try {
        await this.saveVideoFile(file, (label ?? '').trim() || undefined);
      } finally {
        await loading.dismiss();
      }
      
      // Jump to the first video after upload
      setTimeout(() => this.jumpToPage(this.videos.length > 1 ? 1 : 0), 0);
      input.value = '';
      await this.presentVideoUploadedModal();
    } catch (error) {
      console.error('Failed to save video:', error);
      const msg = error instanceof Error ? error.message : 'Video upload failed. Please try again.';
      await this.toast(msg, 'danger');
    }
  }

  /** Pick a video from the gallery using the media service */
  async selectVideoFromGallery() {
    try {
      // On web, use the native file input to avoid blob/file URL fetch issues.
      if (Capacitor.getPlatform() === 'web') {
        this.galleryInput?.nativeElement?.click();
        return;
      }

      const result = await this.mediaService.pickVideoFile();
      
      let file: File;
      
      // Convert picker result into a File object
      if (result.base64) {
        const response = await fetch(result.base64);
        const blob = await response.blob();
        file = new File([blob], result.fileName || 'video.mp4', { type: result.mimeType });
      } else if (result.url) {
        const response = await fetch(result.url);
        const blob = await response.blob();
        file = new File([blob], result.fileName || 'video.mp4', { type: result.mimeType });
      } else {
        throw new Error('No valid video data was received');
      }

      const ok = await this.validateVideoFile(file);
      if (!ok) return;
      
      // Prompt for a name and upload
      const suggested = (result.fileName || '').replace(/\.[^.]+$/, '');
      const label = await this.promptForName('Enter a video name (optional)', suggested);

      const loading = await this.loadingCtrl.create({ message: 'Uploading video...' });
      await loading.present();
      try {
        await this.saveVideoFile(file, (label ?? '').trim() || undefined);
      } finally {
        await loading.dismiss();
      }
      setTimeout(() => this.jumpToPage(this.videos.length > 1 ? 1 : 0), 0);
      await this.presentVideoUploadedModal();
      
    } catch (error) {
      console.error('Video selection failed:', error);
      const msg = error instanceof Error ? error.message : 'Failed to select a video. Please try again.';
      await this.toast(msg, 'danger');
    }
  }

  private async presentVideoUploadedModal(): Promise<void> {
    try {
      const modal = await this.modalCtrl.create({
        component: ConfirmModalComponent,
        cssClass: 'confirm-modal--success',
        backdropDismiss: false,
        componentProps: {
          title: 'Uploaded!',
          message: 'Video uploaded successfully.',
          confirmText: 'OK',
          showDismiss: false,
          tone: 'default',
        },
      });
      await modal.present();
      await modal.onDidDismiss();
    } catch {
      // fallback: do nothing (toast already handled elsewhere)
    }
  }

  /** Validate MP4 + size + duration (max 60 seconds). */
  private async validateVideoFile(file: File): Promise<boolean> {
    const type = (file.type || '').toLowerCase();
    const name = (file.name || '').toLowerCase();

    const isMp4 = type === 'video/mp4' || name.endsWith('.mp4');
    if (!isMp4) {
      await this.toast('MP4 videos only. Please choose an .mp4 file.', 'danger');
      return false;
    }

    if (file.size > VideoMemoriesPage.MAX_VIDEO_BYTES) {
      const mb = Math.round(VideoMemoriesPage.MAX_VIDEO_BYTES / (1024 * 1024));
      await this.toast(`Video is too large. Please upload ${mb}MB or less.`, 'danger');
      return false;
    }

    return await this.validateVideoDuration(file);
  }

  /** Validate video duration (max 60 seconds) + 720p max resolution. */
  private async validateVideoDuration(file: File): Promise<boolean> {
    return new Promise((resolve) => {
      const video = document.createElement('video');
      video.preload = 'metadata';
      const url = URL.createObjectURL(file);
      
      video.onloadedmetadata = () => {
        try { URL.revokeObjectURL(url); } catch {}
        if (video.duration > VideoMemoriesPage.MAX_VIDEO_SECONDS) {
          this.showVideoDurationError();
          resolve(false);
          return;
        }

        const w = Number(video.videoWidth || 0);
        const h = Number(video.videoHeight || 0);
        const longEdge = Math.max(w, h);
        const shortEdge = Math.min(w, h);
        if (
          (w > 0 && h > 0) &&
          (longEdge > VideoMemoriesPage.MAX_VIDEO_LONG_EDGE || shortEdge > VideoMemoriesPage.MAX_VIDEO_SHORT_EDGE)
        ) {
          void this.confirmService.notify(
            'Videos must be 720p max. Please export/record at 720p and try again.',
            'Video quality too high'
          );
          resolve(false);
        } else {
          resolve(true);
        }
      };
      
      video.onerror = () => {
        console.error('Error loading video metadata');
        try { URL.revokeObjectURL(url); } catch {}
        resolve(false);
      };
      
      video.src = url;
    });
  }

  /** Show an error alert when the video is too long */
  private async showVideoDurationError() {
    await this.confirmService.notify(
      'Videos must be 60 seconds or less. Please choose a shorter video.',
      'Video too long'
    );
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // REELS VIEWER
  // ═══════════════════════════════════════════════════════════════════════════════

  openReelsAt(index: number): void {
    this.reelsActiveIndex = Math.max(0, Math.min(index, this.videos.length - 1));
    this.reelsMuted = false;
    this.showReelsMenu = false;
    this.reelsActiveCurrent = 0;
    this.reelsActiveDuration = 0;
    this.reelsIsRenaming = false;
    this.reelsRenameValue = '';
    this.showReels = true;
    this.cdr.detectChanges();

    setTimeout(() => {
      const feed = this.reelsEl?.nativeElement;
      if (!feed) return;
      const h = feed.clientHeight || window.innerHeight;
      feed.scrollTo({ top: this.reelsActiveIndex * h, behavior: 'auto' });
      // Ensure reels have audio by default (gallery previews are the muted ones).
      try {
        this.reelVideoRefs?.forEach((r) => (r.nativeElement.muted = false));
      } catch {}
      this.syncReelsPlayback();
    }, 0);
  }

  closeReels(): void {
    // Make close feel instant: hide first, then pause/cleanup next frame.
    this.showReels = false;
    this.showReelsMenu = false;
    this.reelsIsRenaming = false;
    this.reelsRenameValue = '';
    if (this.reelsSnapTimer) {
      clearTimeout(this.reelsSnapTimer);
      this.reelsSnapTimer = null;
    }
    this.cdr.detectChanges();
    requestAnimationFrame(() => this.pauseAllReels());
  }

  onReelsFeedScroll(): void {
    this.syncReelsPlayback();

    // Force a clean snap so you never see prev/next "slivers".
    // Some mobile browsers still allow partial overscroll even with CSS scroll-snap.
    if (this.reelsSnapTimer) clearTimeout(this.reelsSnapTimer);
    this.reelsSnapTimer = setTimeout(() => {
      this.snapReelsNow();
    }, 120);
  }

  snapReelsNow(): void {
    if (!this.showReels) return;
    if (this.isSnappingReels) return;
    this.isSnappingReels = true;
    try {
      const feed = this.reelsEl?.nativeElement;
      if (!feed) return;
      const h = feed.getBoundingClientRect().height || feed.clientHeight || window.innerHeight;
      if (h <= 0) return;
      const maxIdx = Math.max(0, this.videos.length - 1);
      const idx = Math.max(0, Math.min(Math.round(feed.scrollTop / h), maxIdx));
      // Use auto snap to avoid bounce “peeking” at rest.
      feed.scrollTo({ top: idx * h, behavior: 'auto' });
    } catch {
      // ignore
    } finally {
      // release next frame
      requestAnimationFrame(() => {
        this.isSnappingReels = false;
      });
    }
  }

  toggleReelMute(_: number): void {
    this.reelsMuted = !this.reelsMuted;
    this.reelVideoRefs?.forEach((r) => (r.nativeElement.muted = this.reelsMuted));
  }

  toggleReelsMenu(ev: Event): void {
    try { ev.stopPropagation(); } catch {}
    this.showReelsMenu = !this.showReelsMenu;
    this.cdr.detectChanges();
  }

  onReelsEdit(): void {
    this.showReelsMenu = false;
    const idx = this.reelsActiveIndex;
    const v = this.videos[idx];
    if (!v) return;
    this.reelsIsRenaming = true;
    this.reelsRenameValue = (v.label || '').trim();
    this.cdr.detectChanges();
  }

  async onReelsDelete(): Promise<void> {
    this.showReelsMenu = false;
    if (this.isPatientMode) return;
    const idx = this.reelsActiveIndex;
    if (!this.videos[idx]) return;
    await this.deleteVideoFromGallery(idx);
  }

  cancelReelsRename(): void {
    this.reelsIsRenaming = false;
    this.reelsRenameValue = '';
    this.cdr.detectChanges();
  }

  async saveReelsRename(): Promise<void> {
    if (this.isPatientMode) return;
    const idx = this.reelsActiveIndex;
    const v = this.videos[idx];
    if (!v) return;
    const newLabel = (this.reelsRenameValue || '').trim();
    try {
      await this.firebaseService.updateVideoMetadata(v.id, { title: newLabel || undefined });
      this.videos[idx].label = newLabel || undefined;
      this.reelsIsRenaming = false;
      this.reelsRenameValue = '';
      this.cdr.detectChanges();
      await this.toast('Video title updated!', 'success');
    } catch (e) {
      console.error('Failed to rename video:', e);
      await this.toast('Failed to update video title. Please try again.', 'danger');
    }
  }

  formatReelsTime(seconds: number): string {
    const s = Math.max(0, Math.floor(Number(seconds || 0)));
    const mm = Math.floor(s / 60);
    const ss = String(s % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  }

  onReelLoadedMeta(i: number): void {
    if (!this.showReels) return;
    if (i !== this.reelsActiveIndex) return;
    const v = this.reelVideoRefs?.get(i)?.nativeElement;
    if (!v) return;
    this.reelsActiveDuration = isFinite(v.duration) ? (v.duration || 0) : 0;
    if (this.reelsActiveCurrent > this.reelsActiveDuration) this.reelsActiveCurrent = 0;
    this.cdr.detectChanges();
  }

  onReelTimeUpdate(i: number): void {
    if (!this.showReels) return;
    if (i !== this.reelsActiveIndex) return;
    const v = this.reelVideoRefs?.get(i)?.nativeElement;
    if (!v) return;
    this.reelsActiveCurrent = v.currentTime || 0;
    if (!this.reelsActiveDuration && isFinite(v.duration)) {
      this.reelsActiveDuration = v.duration || 0;
    }
  }

  onReelsSeek(ev: CustomEvent): void {
    const value = Number((ev.detail as any)?.value ?? 0);
    const v = this.reelVideoRefs?.get(this.reelsActiveIndex)?.nativeElement;
    if (!v) return;
    try {
      v.currentTime = Math.max(0, Math.min(value, isFinite(v.duration) ? v.duration : value));
      this.reelsActiveCurrent = v.currentTime || 0;
    } catch {}
  }

  private pauseAllReels(): void {
    this.reelVideoRefs?.forEach((r) => {
      try { r.nativeElement.pause(); } catch {}
    });
  }

  private syncReelsPlayback(): void {
    const feed = this.reelsEl?.nativeElement;
    if (!feed) return;
    const h = feed.clientHeight || window.innerHeight;
    const idx = Math.max(0, Math.min(Math.round(feed.scrollTop / Math.max(h, 1)), this.videos.length - 1));
    this.reelsActiveIndex = idx;
    this.reelsActiveCurrent = 0;
    this.reelsActiveDuration = 0;

    this.reelVideoRefs?.forEach((r, i) => {
      const v = r.nativeElement;
      v.muted = this.reelsMuted;
      v.playsInline = true;
      if (i === idx) {
        v.play().catch(() => {});
      } else {
        try { v.pause(); } catch {}
        try { v.currentTime = 0; } catch {}
      }
    });
  }

  /**
   * Save the video file to Cloudinary and Firebase.
   * Returns the created `VideoView` object.
   */
  private async saveVideoFile(file: File, label?: string): Promise<VideoView> {
    try {
      // Upload to Cloudinary
      const uploadResult = await this.firebaseService.uploadVideoToCloudinaryFixed(file, label);
      
      // Build video metadata
      const meta: VideoMeta = {
        id: uploadResult.id,
        path: '',
        label: uploadResult.title,
        createdAt: Date.now(),
        poster: uploadResult.thumbnailUrl
      };

      const videoView: VideoView = {
        ...meta,
        src: uploadResult.videoUrl
      };

      // Verify the video was saved to Firestore
      const isSaved = await this.firebaseService.verifyVideoSaved(uploadResult.id);
      if (!isSaved) {
        throw new Error('Video upload failed — it was not saved to the database');
      }

      // Dispatch an event for other components
      window.dispatchEvent(new CustomEvent('video-added', { 
        detail: { meta, src: uploadResult.videoUrl } 
      }));

      return videoView;
    } catch (error) {
      console.error('Cloudinary video upload failed:', error);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
      throw new Error(`Failed to save video: ${errorMessage}`);
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // VIDEO EDITING
  // ═══════════════════════════════════════════════════════════════════════════════

  /** Start editing a video's title */
  startEdit(displayIdx: number) {
    if (this.isPatientMode) return;
    const ri = this.realIndex(displayIdx);
    this.editingIndex = ri;
    this.editLabel = (this.videos[ri].label || '').trim();
  }

  /** Handle edit input changes */
  onEditLabelInput(ev: any) {
    const val = ev?.detail?.value ?? ev?.target?.value ?? '';
    this.editLabel = val;
  }

  /** Save the edited title */
  async saveEdit(realIdx: number) {
    if (this.editingIndex !== realIdx) return;
    const newLabel = (this.editLabel || '').trim();
    const video = this.videos[realIdx];
    
    try {
      // Update in Firebase
      await this.firebaseService.updateVideoMetadata(video.id, { title: newLabel || undefined });
      
      // Update local state
      this.videos[realIdx].label = newLabel || undefined;
      this.editingIndex = null;
      this.editLabel = '';
      
      await this.toast('Video title updated!', 'success');
      this.cdr.detectChanges();
    } catch (error) {
      console.error('Failed to update video title:', error);
      await this.toast('Failed to update video title. Please try again.', 'danger');
    }
  }

  /** Cancel editing */
  cancelEdit() {
    this.editingIndex = null;
    this.editLabel = '';
  }

  onCancelMouseDown() { 
    this.cancelPressed = true; 
  }

  onInputBlur(realIdx: number) {
    if (this.cancelPressed) {
      this.cancelPressed = false;
      this.cancelEdit();
      return;
    }
    this.saveEdit(realIdx);
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // TITLE EXPANSION (Patient Mode)
  // ═══════════════════════════════════════════════════════════════════════════════

  /** Check whether the title is expanded */
  isTitleExpanded(displayIdx: number): boolean {
    return this.expandedTitleIndex === displayIdx;
  }

  /** Handle title tap (edit or expand) */
  onTitleTap(displayIdx: number) {
    if (!this.isPatientMode) {
      this.startEdit(displayIdx);
      return;
    }
    this.expandedTitleIndex = (this.expandedTitleIndex === displayIdx) ? null : displayIdx;
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // VIDEO DELETION
  // ═══════════════════════════════════════════════════════════════════════════════

  /** Delete a video from the reels view */
  async deleteVideo(displayIdx: number) {
    if (this.isPatientMode) return;
    const ri = this.realIndex(displayIdx);
    const item = this.videos[ri];
    if (!item) return;

    const ok = await this.confirmService.confirm({
      title: 'Delete this video?',
      message: 'This will remove the video from your device.',
      confirmText: 'Delete',
      cancelText: 'Cancel',
      tone: 'danger'
    });
    if (!ok) return;

    // Delete the local file (if present)
    try { 
      await Filesystem.deleteFile({ path: item.path, directory: Directory.Data }); 
    } catch {}

    // Remove from the local list
    this.videos.splice(ri, 1);
    this.prepareProgress();
    this.rebuildDisplay();

    if (this.expandedTitleIndex === displayIdx) this.expandedTitleIndex = null;

    this.cdr.detectChanges();
    setTimeout(() => this.jumpToPage(this.videos.length > 1 ? 1 : 0), 0);
  }

  /** Delete a video from the gallery view */
  async deleteVideoFromGallery(index: number) {
    if (this.isPatientMode) return;

    const video = this.videos[index];
    if (!video) return;

    const ok = await this.confirmService.confirm({
      title: 'Delete video?',
      message: `Remove “${video.label || 'this video'}” from your memories? This can’t be undone.`,
      confirmText: 'Delete',
      cancelText: 'Cancel',
      tone: 'danger'
    });
    if (ok) await this.performDeleteVideo(index);
  }

  /** Perform video deletion */
  private async performDeleteVideo(index: number) {
    try {
      const video = this.videos[index];
      if (!video) return;

      // Delete from Cloudinary and Firebase
      const success = await this.firebaseService.universalDeleteVideo(video.id);
      
      if (success) {
        await this.toast('Video deleted from all platforms!', 'success');
      } else {
        throw new Error('Universal deletion failed');
      }

      // Close the detail view if this video is currently selected
      if (this.selectedVideo && this.selectedVideo.id === video.id) {
        this.closeDetailView();
      }

      this.cdr.detectChanges();
    } catch (error) {
      console.error('Failed to delete video:', error);
      await this.toast('Failed to delete video. Please try again.', 'danger');
    }
  }

  /** Delete a video from the detail view */
  async deleteVideoFromDetail(video: any) {
    if (!video) return;
    
    const ok = await this.confirmService.confirm({
      title: 'Delete video?',
      message: `Remove “${video.label || 'this video'}”? This can’t be undone.`,
      confirmText: 'Delete',
      cancelText: 'Cancel',
      tone: 'danger'
    });
    if (!ok) return;

    try {
      if (video.id) {
        const success = await this.firebaseService.deleteVideoFromCloudinary(video.id);

        if (success) {
          this.closeDetailView();
          await this.toast('Video deleted!', 'success');
          setTimeout(() => this.attachVideosSubscription(), 1000);
        } else {
          throw new Error('Deletion failed');
        }
      }
    } catch (err) {
      console.error('Failed to delete video:', err);
      await this.toast('Failed to delete video. Please try again.', 'danger');
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // SELECTION MODE (Bulk Delete)
  // ═══════════════════════════════════════════════════════════════════════════════

  /** Toggle selection mode on/off */
  toggleSelectionMode() {
    this.isSelectionMode = !this.isSelectionMode;
    if (!this.isSelectionMode) {
      this.selectedVideos.clear();
      this.selectOneVideoId = null;
      this.showSelectOneActionsModal = false;
    }
    this.cdr.detectChanges();
  }

  /** Toggle selection for a single video */
  toggleVideoSelection(videoId: string) {
    // Single-select behavior (requested): only one video at a time.
    const id = (videoId || '').trim();
    if (!id) return;

    if (this.selectedVideos.has(id)) {
      this.selectedVideos.clear();
      this.selectOneVideoId = null;
      this.showSelectOneActionsModal = false;
      this.cdr.detectChanges();
      return;
    }

    this.selectedVideos.clear();
    this.selectedVideos.add(id);
    this.selectOneVideoId = id;
    this.showSelectOneActionsModal = true;
    this.cdr.detectChanges();
  }

  closeSelectOneActionsModal(): void {
    this.showSelectOneActionsModal = false;
    this.cdr.detectChanges();
  }

  private selectedOneVideo(): { video: VideoView; index: number } | null {
    const id = (this.selectOneVideoId || '').trim();
    if (!id) return null;
    const index = this.videos.findIndex((v) => v.id === id);
    if (index < 0) return null;
    return { video: this.videos[index], index };
  }

  onSelectOneEdit(): void {
    this.closeSelectOneActionsModal();
    const sel = this.selectedOneVideo();
    if (!sel) return;
    this.editVideo(sel.video);
    this.isSelectionMode = false;
    this.selectedVideos.clear();
    this.selectOneVideoId = null;
    this.cdr.detectChanges();
  }

  async onSelectOneDelete(): Promise<void> {
    this.closeSelectOneActionsModal();
    const sel = this.selectedOneVideo();
    if (!sel) return;
    try {
      await this.deleteVideoFromGallery(sel.index);
    } finally {
      this.isSelectionMode = false;
      this.selectedVideos.clear();
      this.selectOneVideoId = null;
      this.cdr.detectChanges();
    }
  }

  /** Select all videos */
  selectAllVideos() {
    this.videos.forEach(video => {
      this.selectedVideos.add(video.id);
    });
    this.cdr.detectChanges();
  }

  /** Delete all selected videos */
  async deleteSelectedVideos() {
    if (this.selectedVideos.size === 0) return;

    const n = this.selectedVideos.size;
    const ok = await this.confirmService.confirm({
      title: 'Delete videos?',
      message: `Delete ${n} selected video${n === 1 ? '' : 's'}? This can’t be undone.`,
      confirmText: 'Delete',
      cancelText: 'Cancel',
      tone: 'danger'
    });
    if (!ok) return;

    const idsToDelete = Array.from(this.selectedVideos);
    let deletedCount = 0;

    for (const id of idsToDelete) {
      try {
        const success = await this.firebaseService.universalDeleteVideo(id);
        if (success) deletedCount++;
      } catch (e) {
        console.error('Error deleting a video:', e);
      }
    }

    this.selectedVideos.clear();
    this.isSelectionMode = false;

    await this.toast(`${deletedCount} video(s) deleted!`, 'success');
    this.cdr.detectChanges();
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // DETAIL MODAL
  // ═══════════════════════════════════════════════════════════════════════════════

  /** Open the detail view for a video */
  openDetailView(video: VideoView, index: number) {
    this.selectedVideo = video;
    this.selectedVideoIndex = index;
    this.showDetailModal = true;
    this.editLabel = video.label || '';
  }

  /** Close the detail view */
  closeDetailView() {
    this.showDetailModal = false;
    this.selectedVideo = null;
    this.selectedVideoIndex = -1;
    this.isDetailVideoPlaying = false;
    this.detailVideoCurrent = 0;
    this.detailVideoDuration = 0;
  }

  /** Handle when the detail video metadata has loaded */
  onDetailVideoLoaded() {
    const video = this.detailVideoRef?.nativeElement;
    if (video) {
      this.detailVideoDuration = video.duration || 0;
    }
  }

  /** Handle detail video time updates */
  onDetailVideoTimeUpdate() {
    const video = this.detailVideoRef?.nativeElement;
    if (video) {
      this.detailVideoCurrent = video.currentTime || 0;
    }
  }

  /** Toggle play/pause in the detail view */
  toggleDetailVideoPlay() {
    const video = this.detailVideoRef?.nativeElement;
    if (!video) return;

    if (this.isDetailVideoPlaying) {
      video.pause();
      this.isDetailVideoPlaying = false;
    } else {
      video.play().then(() => {
        this.isDetailVideoPlaying = true;
      }).catch(() => {
        this.isDetailVideoPlaying = false;
      });
    }
  }

  /** Seek within the detail video */
  onDetailVideoSeek(event: CustomEvent) {
    const video = this.detailVideoRef?.nativeElement;
    if (!video) return;

    const value = Number(event.detail?.value || 0);
    video.currentTime = value;
    this.detailVideoCurrent = value;
  }

  /** Go to the previous video in the detail view */
  goToPreviousVideo() {
    if (this.selectedVideoIndex > 0) {
      const prevIndex = this.selectedVideoIndex - 1;
      this.openDetailView(this.videos[prevIndex], prevIndex);
    }
  }

  /** Go to the next video in the detail view */
  goToNextVideo() {
    if (this.selectedVideoIndex < this.videos.length - 1) {
      const nextIndex = this.selectedVideoIndex + 1;
      this.openDetailView(this.videos[nextIndex], nextIndex);
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // EDIT MODAL
  // ═══════════════════════════════════════════════════════════════════════════════

  /** Open the edit modal */
  editVideo(video: any) {
    if (!video) return;
    this.videoBeingEdited = video;
    this.editVideoTitle = video.label || '';
    this.showEditModal = true;
  }

  /** Close the edit modal */
  closeEditModal() {
    this.showEditModal = false;
    this.videoBeingEdited = null;
    this.editVideoTitle = '';
  }

  /** Save video edits */
  async saveVideoEdit() {
    if (!this.videoBeingEdited) return;

    try {
      this.videoBeingEdited.label = this.editVideoTitle;
      
      this.prepareProgress();
      this.rebuildDisplay();
      
      // Update in Firebase
      if (this.videoBeingEdited.id) {
        await this.firebaseService.updateVideoMetadata(this.videoBeingEdited.id, {
          title: this.editVideoTitle
        });
      }
      
      // Update the selected video if it matches
      if (this.selectedVideo && this.selectedVideo.id === this.videoBeingEdited.id) {
        this.selectedVideo.label = this.editVideoTitle;
      }
      
      await this.toast('Video updated', 'success');
      this.closeEditModal();
    } catch (err) {
      console.error('Failed to update video:', err);
      await this.toast('Failed to update video', 'danger');
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // VIDEO PLAYBACK HANDLERS
  // ═══════════════════════════════════════════════════════════════════════════════

  /** Handle when video metadata has loaded */
  onLoadedMeta(displayIdx: number) {
    const v = this.getVideo(displayIdx);
    if (!v) return;
    const dur = isFinite(v.duration) ? v.duration : 0;
    const ri = this.realIndex(displayIdx);
    this.ensureProgressIndex(ri);
    this.progress[ri].duration = dur > 0 ? dur : 0;
  }

  /** Handle video time updates */
  onTimeUpdate(displayIdx: number) {
    const v = this.getVideo(displayIdx);
    if (!v) return;
    const ri = this.realIndex(displayIdx);
    this.ensureProgressIndex(ri);
    this.progress[ri].current = v.currentTime || 0;
    if (!this.progress[ri].duration && isFinite(v.duration)) {
      this.progress[ri].duration = v.duration || 0;
    }
  }

  /** Handle seek slider changes */
  onSeek(ev: CustomEvent, displayIdx: number) {
    const value = (ev.detail as any).value ?? 0;
    const v = this.getVideo(displayIdx);
    if (!v) return;
    v.currentTime = Number(value) || 0;
    const ri = this.realIndex(displayIdx);
    this.ensureProgressIndex(ri);
    this.progress[ri].current = v.currentTime;
  }

  /** Handle video tap (play/pause) */
  onVideoTap(displayIdx: number) {
    const v = this.getVideo(displayIdx);
    if (!v) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  }

  /** Check whether a video is playing */
  isPlaying(displayIdx: number): boolean {
    const v = this.getVideo(displayIdx);
    return !!v && !v.paused && !v.ended && v.currentTime > 0;
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // EVENT HANDLERS (Custom Events)
  // ═══════════════════════════════════════════════════════════════════════════════

  /** Handle the \"video-added\" event */
  private onVideoAdded = (e: CustomEvent) => {
    try {
      const detail: any = (e as any).detail;
      if (!detail || !detail.meta || !detail.src) return;
      
      const newVid: VideoView = {
        id: detail.meta.id,
        path: detail.meta.path,
        label: detail.meta.label,
        createdAt: detail.meta.createdAt,
        poster: detail.meta.poster || detail.meta.thumbnailUrl || detail.thumbnail || detail.thumb,
        src: detail.src || detail.meta.videoUrl || detail.meta.downloadURL || detail.meta.videoURL || detail.url
      };
      
      // Don't add duplicates
      if (this.videos.some(v => v.id === newVid.id)) return;
      
      this.videos.unshift(newVid);
      
      // Generate a thumbnail if missing
      if (!newVid.poster && newVid.src) {
        this.generateThumbnailFromVideo(newVid.src).then((dataUrl) => {
          if (dataUrl) {
            newVid.poster = dataUrl;
            this.cdr.detectChanges();
          }
        }).catch(() => {});
      }
      
      this.displayVideos = this.makeLoopDisplay(this.videos);
      this.progress.unshift({ current: 0, duration: 0 });
      this.cdr.detectChanges();
    } catch (error) {
      console.error('Error handling video-added event:', error);
    }
  }

  /** Handle the \"video-deleted-universal\" event */
  private onVideoDeletedUniversal = (e: CustomEvent) => {
    try {
      const detail: any = (e as any).detail;
      
      if (detail?.videoId) {
        const videoIndex = this.videos.findIndex(v => v.id === detail.videoId);
        if (videoIndex !== -1) {
          this.videos.splice(videoIndex, 1);
          this.rebuildDisplay();
          this.prepareProgress();
          this.cdr.detectChanges();
          
          // Close the detail view if this video is currently selected
          if (this.selectedVideo && this.selectedVideo.id === detail.videoId) {
            this.closeDetailView();
          }
          
          const message = detail.cloudinaryDeleted && detail.firebaseDeleted
            ? 'Video deleted from all platforms'
            : 'Video deleted (some platforms may have failed)';
          
          this.toast(message, detail.cloudinaryDeleted && detail.firebaseDeleted ? 'success' : 'warning');
        }
      }
    } catch (error) {
      console.error('Error handling universal deletion event:', error);
    }
  };

  /** Handle the \"videos-synced\" event */
  private onVideosSynced = (e: CustomEvent) => {
    try {
      const detail: any = (e as any).detail;
      
      // Handle deleted videos
      if (Array.isArray(detail?.deletedIds) && detail.deletedIds.length > 0) {
        const ids: string[] = detail.deletedIds;
        let removed = 0;
        ids.forEach(id => {
          const idx = this.videos.findIndex(v => v.id === id);
          if (idx !== -1) {
            this.videos.splice(idx, 1);
            removed++;
          }
        });
        if (removed > 0) {
          this.prepareProgress();
          this.rebuildDisplay();
          this.showSyncNotification({ added: 0, updated: 0, deleted: removed }).catch(() => {});
        }
      }

      // Handle added/updated videos
      if (detail.added > 0 || detail.updated > 0) {
        this.showSyncNotification(detail);
        setTimeout(() => this.attachVideosSubscription(), 1000);
      }
    } catch (error) {
      console.error('Error handling videos-synced event:', error);
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // UTILITY FUNCTIONS
  // ═══════════════════════════════════════════════════════════════════════════════

  /** Build a looped display array (padding for infinite scroll) */
  private makeLoopDisplay(list: VideoView[]): VideoView[] {
    if (!list || list.length <= 1) return (list || []).slice();
    const first = list[0];
    const last = list[list.length - 1];
    return [last, ...list, first];
  }

  /** Get a video element by display index */
  private getVideo(displayIdx: number): HTMLVideoElement | null {
    const ref = this.vidRefs?.get(displayIdx);
    return ref?.nativeElement ?? null;
  }

  /** Ensure a progress entry exists for the given index */
  private ensureProgressIndex(realIdx: number) {
    if (!this.progress[realIdx]) {
      this.progress[realIdx] = { current: 0, duration: 0 };
    }
  }

  /** Prompt the user for a name */
  private async promptForName(header: string, value: string): Promise<string | null> {
    const alert = await this.alertCtrl.create({
      header,
      cssClass: 'alala-ion-alert',
      inputs: [{ name: 'label', type: 'text', placeholder: '(optional)', value }],
      buttons: [{ text: 'Skip', role: 'cancel' }, { text: 'Save', role: 'confirm' }],
      backdropDismiss: true,
    });
    await alert.present();
    const { role, data } = await alert.onDidDismiss();
    if (role !== 'confirm') return null;
    return (data?.values?.label ?? '') as string;
  }

  /** Generate a thumbnail from a video URL */
  private generateThumbnailFromVideo(videoUrl: string): Promise<string | null> {
    return new Promise((resolve) => {
      try {
        const video = document.createElement('video') as HTMLVideoElement;
        video.crossOrigin = 'anonymous';
        video.preload = 'auto';
        video.muted = true;
        video.playsInline = true;
        video.src = videoUrl;

        const cleanup = () => {
          try { video.pause(); } catch {}
          video.src = '';
          
        };

        const seekToPreviewTime = () => {
          try {
            const dur = Number.isFinite(video.duration) ? video.duration : 0;
            const target = Math.max(0.1, Math.min(1, dur ? dur * 0.05 : 1));
            video.currentTime = target;
          } catch {}
        };

        const onSeeked = () => {
          try {
            const canvas = document.createElement('canvas') as HTMLCanvasElement;
            canvas.width = video.videoWidth || 320;
            canvas.height = video.videoHeight || 180;
            const ctx = canvas.getContext('2d');
            if (!ctx) { cleanup(); resolve(null); return; }
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const dataUrl = canvas.toDataURL('image/png');
            cleanup();
            resolve(dataUrl);
          } catch (err) {
            cleanup();
            resolve(null);
          }
        };

        const onError = () => { cleanup(); resolve(null); };

        // Some files have a black/empty first frame; seeking slightly forward helps.
        video.addEventListener('loadeddata', seekToPreviewTime, { once: true });
        video.addEventListener('loadedmetadata', seekToPreviewTime, { once: true });
        video.addEventListener('seeked', onSeeked, { once: true });
        video.addEventListener('error', onError, { once: true });

        // Timeout fallback
        setTimeout(() => {
          try {
            const canvas = document.createElement('canvas') as HTMLCanvasElement;
            canvas.width = video.videoWidth || 320;
            canvas.height = video.videoHeight || 180;
            const ctx = canvas.getContext('2d');
            if (!ctx) { cleanup(); resolve(null); return; }
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const dataUrl = canvas.toDataURL('image/png');
            cleanup();
            resolve(dataUrl);
          } catch (err) {
            cleanup();
            resolve(null);
          }
        }, 1500);

      } catch (e) {
        resolve(null);
      }
    });
  }

  /** Generate thumbnails for videos that don't have one */
  private generateThumbnailsForVideos() {
    this.videos.forEach((vid) => {
      if (!vid.poster && vid.src) {
        this.generateThumbnailFromVideo(vid.src).then((dataUrl) => {
          if (dataUrl) {
            vid.poster = dataUrl;
            this.cdr.detectChanges();
          }
        }).catch((err) => {
          console.debug('Thumbnail generation failed for', vid.id, err);
        });
      }
    });
  }

  /** Handle thumbnail image errors */
  onThumbError(ev: Event, video?: VideoView) {
    try {
      const img = ev?.target as HTMLImageElement | null;
      if (img) img.src = this.placeholderDataUrl;
      if (video) video.poster = this.placeholderDataUrl;
      this.cdr.detectChanges();
    } catch (e) {}
  }

  /** Handle thumbnail video errors */
  onThumbVideoError(ev: Event, video?: VideoView) {
    try {
      const vid = ev?.target as HTMLVideoElement | null;
      if (vid) {
        try { vid.pause(); } catch {}
        vid.poster = this.placeholderDataUrl;
        vid.src = '';
      }
      if (video) {
        video.poster = this.placeholderDataUrl;
        video.src = '';
      }
      this.cdr.detectChanges();
    } catch (e) {}
  }

  /** Format seconds as M:SS */
  formatTime(sec: number): string {
    if (!sec || !isFinite(sec)) return '0:00';
    const s = Math.floor(sec % 60).toString().padStart(2, '0');
    const m = Math.floor(sec / 60);
    return `${m}:${s}`;
  }

  /** Format duration as M:SS */
  formatDuration(seconds: number): string {
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = Math.floor(seconds % 60);
    return `${minutes}:${remainingSeconds.toString().padStart(2, '0')}`;
  }

  /** Navigate back */
  goBack() {
    this.location.back();
  }

  /** Show a toast message */
  private async toast(message: string, color: 'success' | 'warning' | 'danger' | 'primary' = 'primary') {
    const t = await this.toastCtrl.create({
      message,
      duration: 2000,
      color,
      position: 'bottom'
    });
    await t.present();
  }
}
