// Angular core: Component decorator + lifecycle hook types
import { Component, OnDestroy } from '@angular/core';
// Navigation service (lakaw gikan niini nga page padung lain route)
import { Router } from '@angular/router';
// Ionic: dialogs + page lifecycle (pag-sulod sa screen → fresh game kung gikan Brain Games)
import { AlertController, ViewWillEnter } from '@ionic/angular';
// App service para ma-connect sa Firebase / patient context
import { FirebaseService } from '../../services/firebase.service';
// Helper para ma-save ang game session results (Progress tracking)
import { ProgressPage } from '../progress/progress.page';
import { ConfirmService } from '../../services/confirm.service';


// Unsa nga “screen/step” ang active karon (gipadagan sa HTML nga `*ngIf="phase === ..."`)
type Phase = 'study' | 'distraction' | 'recall' | 'result';
/** Quick calm task — color match (saved for analytics). */
// Unsa nga klase sa distraction ang gigamit (karon: color match lang)
type DistractionType = 'color';

/** Distinct solids only — no similar shades (red / blue / green / yellow). */
// ID sa distraction colors (limit lang para di confusing ang parehong shades)
type CalmColorId = 'red' | 'blue' | 'green' | 'yellow';

// Usa ka distraction button (naa sulod ang color paint + label + id para logic)
interface CalmColorOption {
  id: CalmColorId; // logical key (mo-match sa referenceColorId)
  hex: string; // CSS color string para sa button background (`[style.background-color]`)
  label: string; // text para sa accessibility (`aria-label`)
}

// Usa ka card sa recall grid (tap para select)
interface RecallCard {
  id: number; // index ID para ma-identify ang card sa click handler
  /** Image URL under `src/assets/` (e.g. `assets/memory-recall/apple.png`). */
  emoji: string; // NOTE: ngalan lang ni nga "emoji" pero string path gihapon sa image
  isSelected: boolean; // user tapped this card in recall phase
  isCorrect?: boolean; // optional flag after submit (kung sakto ba gikan sa studyCards)
}

@Component({
  selector: 'app-memory-recall-challenge',
  templateUrl: './memory-recall-challenge.page.html',
  styleUrls: ['./memory-recall-challenge.page.scss'],
  standalone: false,
})
export class MemoryRecallChallengePage implements OnDestroy, ViewWillEnter {
  // =============================================================================
  // Duwa = 4 nga "pages" (parehas sa `phase` sa HTML). Sunod-sunod ni sa flow:
  //   1) study        — tan-awa ang 3 pictures
  //   2) distraction  — color match (calm break)
  //   3) recall       — pilia ang 3 gikan sa 6 cards
  //   4) result       — score + message + Play again / back
  // =============================================================================
  phase: Phase = 'study';

  // --- PAGE 1 — STUDY (unang screen sa round) ---
  // Lista sa 3 image paths nga kinahanglan tan-awon sa study phase
  studyCards: string[] = [];
  /** Fixed catalog — each round picks a random subset in `startNewRound` / deck build. */
  private readonly imagePool = [
    'assets/memory-recall/apple.png',
    'assets/memory-recall/moon.png',
    'assets/memory-recall/car.png',
    'assets/memory-recall/tulips.png',
    'assets/memory-recall/blocks.png',
    'assets/memory-recall/clock.png',
    'assets/memory-recall/beach-ball.png',
    'assets/memory-recall/socks.png',
    'assets/memory-recall/butterfly.png',
    'assets/memory-recall/sewing-machine.png',
    'assets/memory-recall/dog.png',
    'assets/memory-recall/cat.png',
  ];

  // --- PAGE 2 — DISTRACTION (ikaduhang screen: color match) ---
  distractionType: DistractionType = 'color';
  distractionPrompt = ''; // instruction text nga makita sa distraction UI
  distractionCompleted = false; // na-human ba ang distraction task (para ma-save sa analytics)
  /** Simple colors: klaro kaayo ang kalainan (easy for elderly users). */
  readonly calmColorOptions: CalmColorOption[] = [
    { id: 'red', hex: '#C62828', label: 'Red' },
    { id: 'blue', hex: '#1565C0', label: 'Blue' },
    { id: 'green', hex: '#2E7D32', label: 'Green' },
    { id: 'yellow', hex: '#F9A825', label: 'Yellow' },
  ];
  referenceColorId: CalmColorId = 'red'; // unsa nga color ang target nga dapat tapaton (na-random sa setupDistraction)
  wrongHighlightId: CalmColorId | null = null; // kung sayop ang tap, highlight gamay ang wrong swatch

  // --- PAGE 3 — RECALL (ikatulong screen: 6 cards, max 3 pilion) ---
  // Lista sa 6 recall cards (3 gikan study + 3 distractions)
  recallCards: RecallCard[] = [];
  // Lista sa IDs nga napili na sa recall (para ma-limit ang pilian)
  selectedAnswers: number[] = [];

  // --- PAGE 4 — RESULT (ikaupat nga screen) + data para sa save ---
  score = 0; // pila ka sakto nga napili
  falseSelections = 0; // pila ka sayop nga napili (gikan sa selected set)
  isPerfectRun = false; // true kung 100% (lahi ang message sa HTML)

  // Result helpers (so user can learn correct answers)
  correctAnswerCards: string[] = [];
  missedAnswerCards: string[] = [];
  wrongPickedCards: string[] = [];

  // --- SHARED (gigamit sa daghan nga step) ---
  isBusy = false; // i-lock ang buttons para di ma-double tap
  feedbackMessage = ''; // gamay nga text (dili ang main title sa result — naa sa HTML)
  private feedbackTimeoutId: number | null = null; // browser timer ID — auto-clear sa feedback; i-cancel on leave
  private recallStartedAtMs: number | null = null; // recall start — mao ni basehan sa "Total Time" (recall phase only)

  constructor(
    private router: Router, // page navigation
    private alertCtrl: AlertController, // confirmation dialogs
    private firebaseService: FirebaseService, // dependency para ma-save ang session
    private confirmService: ConfirmService
  ) {}

  // =============================================================================
  // LIFECYCLE & NAVIGATION (dili “page” sa duwa, pero related sa page)
  // =============================================================================
  ngOnDestroy() {
    // Important: clear timers kung mo-exit sa page (para walay "ghost" message mu-pop later)
    this.clearTimers();
  }

  ionViewWillEnter() {
    // Pag-open niini nga game gikan Brain Games (o bisan unsang pag-balik dinhi): always “Ready?” — dili magpadayon sa recall/distraction nga gihuman sa miaging sulod
    this.resetToReadyScreen();
    void this.presentReadyIntroModal();
  }

  async onBackTapped() {
    // If the round hasn't started yet (still at the initial "Ready?" state), exit immediately.
    if (this.phase === 'study' && (this.studyCards || []).length === 0) {
      this.leaveToBrainGames();
      return;
    }

    // Always ask confirmation (even in study) to avoid accidental resets.
    // `alert` = Ionic Alert instance (popup) — sunod line mu-define ang text/buttons, unya `present()` para makita
    const alert = await this.alertCtrl.create({
      header: 'Leave this game?',
      message: 'If you leave now, your current round will reset. Next time you open this game, it will start over.',
      buttons: [
        { text: 'Continue', role: 'cancel' },
        { text: 'Back to Brain Games', handler: () => this.leaveToBrainGames() },
      ],
    });
    await alert.present();
  }

  backToBrainGames() {
    // Result → Brain Games: i-clear gihapon para sunod nga sulod fresh gihapon
    this.leaveToBrainGames();
  }

  /** I-reset ang tanan ngadto sa initial “Ready?” screen (`studyCards` walay sulod) — walay mid-game nga ma-save. */
  private resetToReadyScreen() {
    this.clearTimers();
    this.recallStartedAtMs = null;
    this.phase = 'study';
    this.isBusy = false;
    this.feedbackMessage = '';
    this.isPerfectRun = false;
    this.studyCards = [];
    this.recallCards = [];
    this.selectedAnswers = [];
    this.score = 0;
    this.falseSelections = 0;
    this.correctAnswerCards = [];
    this.missedAnswerCards = [];
    this.wrongPickedCards = [];
    this.distractionType = 'color';
    this.distractionPrompt = '';
    this.distractionCompleted = false;
    this.wrongHighlightId = null;
    this.referenceColorId = 'red';
  }

  private leaveToBrainGames() {
    this.resetToReadyScreen();
    void this.router.navigate(['/brain-games']);
  }

  private async presentReadyIntroModal(): Promise<void> {
    // Only show at the initial "Ready?" state.
    if (this.phase !== 'study') return;
    if ((this.studyCards || []).length !== 0) return;

    const ok = await this.confirmService.confirm({
      title: 'Ready?',
      message: [
        'Read this first:',
        '',
        '• Study 3 cards (no timer).',
        '• Do a quick calm color match.',
        '• Pick the same 3 cards you saw earlier.',
      ].join('\n'),
      confirmText: 'Start',
      cancelText: 'Back',
      showDismiss: true,
    });

    if (!ok) {
      this.leaveToBrainGames();
      return;
    }

    this.startNewRound();
  }

  // =============================================================================
  // PAGE 1 — STUDY
  // =============================================================================
  startNewRound() {
    // Bag-ong round (gigamit sa "Start" sa first screen ug "Play Again" sa result screen)
    this.clearTimers();
    this.recallStartedAtMs = null;

    this.phase = 'study';
    this.isBusy = false;
    this.feedbackMessage = '';
    this.isPerfectRun = false;

    // Pili-a ang 3 random images gikan sa `imagePool` (walay timer = calm)
    this.studyCards = this.pickUniqueImages(3);
    this.recallCards = [];
    this.selectedAnswers = [];
    this.score = 0;
    this.falseSelections = 0;
    this.correctAnswerCards = [];
    this.missedAnswerCards = [];
    this.wrongPickedCards = [];

    this.distractionCompleted = false;
    // I-prepare ang distraction (random color target) bisan wala pa mo "Done" sa study
    this.setupDistraction();
  }

  doneStudying() {
    // "Done" button: gikan study -> distraction
    if (this.phase !== 'study') return;
    if (!this.studyCards.length) return;

    // `setupDistraction()` gicall na sa `startNewRound()` (ready na ang target color)
    this.phase = 'distraction';
    this.isBusy = false;
    this.feedbackMessage = '';
  }

  // `count` = pila ka pictures ang ipakita sa study phase (karon fixed = 3)
  private pickUniqueImages(count: number): string[] {
    // Randomized study set
    return this.shuffle([...this.imagePool]).slice(0, count);
  }

  // =============================================================================
  // PAGE 2 — DISTRACTION
  // =============================================================================
  get referenceColorHex(): string {
    // Used by HTML to render the "target" color swatch
    // `c` = usa ka entry gikan `calmColorOptions`; gipangita ang match sa `referenceColorId` para makuha ang `hex`
    return this.calmColorOptions.find(c => c.id === this.referenceColorId)?.hex ?? '#1565C0';
  }

  // `choice` = unsa nga color ang gi-tap sa user (ikumpara sa `referenceColorId`)
  onCalmColorPick(choice: CalmColorId) {
    // Distraction step: gikan distraction -> recall (kung sakto ang color)
    if (this.phase !== 'distraction') return;
    if (this.isBusy) return;
    if (this.distractionCompleted) return;

    if (choice === this.referenceColorId) {
      this.isBusy = true;
      this.wrongHighlightId = null;
      this.distractionCompleted = true;
      // Gamay nga positive feedback una, dayon molarga ug recall
      this.setFeedback('Good job!', 900);
      window.setTimeout(() => this.goToRecall(), 900);
      return;
    }

    this.isBusy = true;
    this.wrongHighlightId = choice;
    this.feedbackMessage = 'That was a good try';
    if (this.feedbackTimeoutId !== null) {
      window.clearTimeout(this.feedbackTimeoutId);
    }
    this.feedbackTimeoutId = window.setTimeout(() => {
      this.feedbackMessage = '';
      this.wrongHighlightId = null;
      this.isBusy = false;
      this.feedbackTimeoutId = null;
    }, 1500);
  }

  private setupDistraction() {
    // I-random ang target color + i-set ang instruction text
    this.distractionType = 'color';
    this.distractionCompleted = false;
    this.isBusy = false;
    this.wrongHighlightId = null;
    const roll = Math.floor(Math.random() * this.calmColorOptions.length); // random index sa calmColorOptions
    this.referenceColorId = this.calmColorOptions[roll].id;
    this.distractionPrompt = 'Tap the same color below.';
  }

  // =============================================================================
  // PAGE 3 — RECALL (gawas gikan distraction → mosulod dinhi)
  // =============================================================================
  private goToRecall() {
    // Distraction -> recall: build ang 6-card deck
    this.isBusy = false;
    this.feedbackMessage = '';
    this.wrongHighlightId = null;
    this.phase = 'recall';
    // Start timer for recall phase only (mao ni gamiton sa Total Time)
    this.recallStartedAtMs = Date.now();
    this.buildRecallDeck();
  }

  private buildRecallDeck() {
    // 3 sakto + 3 distractors = 6 total (para nice grid sa UI)
    const correct = [...this.studyCards]; // copy sa study images (mosud sa recall pool)
    const distractors = this.imagePool.filter(e => !correct.includes(e)); // kuha ug mga picture nga wala sa study

    // 3 studied + 3 distractors = 6 cards (clean 3×2 grid).
    const deckEmojis = this.shuffle([...correct, ...distractors.slice(0, 3)]); // mix ug shuffle ang final 6 cards

    // `emoji` = image path sa card; `idx` = 0..5 nga ID para ma-link ang tap gikan HTML
    this.recallCards = deckEmojis.map((emoji, idx) => ({
      id: idx,
      emoji,
      isSelected: false,
    }));
    this.selectedAnswers = [];
  }

  // `cardId` = `RecallCard.id` gikan sa template click (kung unsa nga card ang gi-tap)
  toggleRecallCard(cardId: number) {
    // Recall step: tap lang para select/unselect (dili ang tanan, limit = 3)
    if (this.phase !== 'recall') return;
    if (this.isBusy) return;

    const card = this.recallCards.find(c => c.id === cardId); // pangitaon ang card nga gi-tap
    if (!card) return;

    const alreadySelected = card.isSelected; // kung naka-select na ba daan
    const maxSelectable = this.studyCards.length; // dapat pareho ra og pilipaon sa recall ug study count (usually 3)

    if (!alreadySelected && this.selectedAnswers.length >= maxSelectable) {
      // Calm hint — no penalties.
      this.setFeedback(`Select ${maxSelectable} cards only 😊`, 1200);
      return;
    }

    card.isSelected = !card.isSelected;
    // Keep a simple list of selected IDs so we can enforce limits easily
    this.selectedAnswers = this.recallCards.filter(c => c.isSelected).map(c => c.id);
  }

  submitRecall() {
    // Submit: compute score -> (1) gamay nga text sa `feedbackMessage` -> (2) `result` screen
    if (this.phase !== 'recall') return;
    if (this.isBusy) return;

    // Required: dapat kompleto ang selection (3) before submit
    const requiredCount = this.studyCards.length;
    if (this.selectedAnswers.length !== requiredCount) {
      this.setFeedback(`Select ${requiredCount} cards before submitting 😊`, 1400);
      return;
    }

    this.isBusy = true;

    const selected = this.recallCards.filter(c => c.isSelected); // tanan napili
    const correct = selected.filter(c => this.studyCards.includes(c.emoji)); // napili nga sakto
    const falseSelected = selected.filter(c => !this.studyCards.includes(c.emoji)); // napili nga sayop
    const missed = this.studyCards.filter(img => !selected.some(s => s.emoji === img));

    this.score = correct.length;
    this.falseSelections = falseSelected.length;

    // Build "review" lists for the result screen
    this.correctAnswerCards = this.studyCards.slice(0);
    this.missedAnswerCards = missed.slice(0);
    this.wrongPickedCards = falseSelected.map(c => c.emoji);

    this.recallCards.forEach(c => {
      // `c` = usa ka recall card; i-flag ang `isCorrect` para makita sa result UI kung sakto ba ang image gikan study
      c.isCorrect = this.studyCards.includes(c.emoji);
    });

    const percent = Math.round((this.score / this.studyCards.length) * 100); // overall accuracy sa recall
    this.isPerfectRun = percent === 100;

    // NOTE: Kani kay gamay nga message lang while still in recall phase (mobalik blank later).
    // Ang "dagko nga title" sa RESULT screen anaa sa `.page.html` (pero pareho gihapon encouragement style).
    if (percent === 100) this.setFeedback('Good job 😊', 1200);
    else if (percent >= 50) this.setFeedback('Nice try 😊', 1200);
    else this.setFeedback('It’s okay 😊 try again gently', 1200);

    window.setTimeout(() => {
      // Human og gamay nga delay para makita ang encouragement una
      this.phase = 'result';
      this.isBusy = false;
      // Build session data, then save to Firebase for progress tracking.
      const sessionData = this.buildSessionData();
      void ProgressPage.saveGameSession(this.firebaseService, sessionData as any).catch(() => {});
    }, 900);
  }

  // =============================================================================
  // PAGE 4 — RESULT
  // =============================================================================
  playAgain() {
    // Result -> bag-ong round (balik sa study)
    this.startNewRound();
  }

  get recallPercent(): number {
    // Used for saving results (percent-based metric)
    if (!this.studyCards.length) return 0;
    return Math.round((this.score / this.studyCards.length) * 100);
  }

  get retentionRate(): number {
    // Same as recall percent for this design.
    return this.recallPercent;
  }

  private buildSessionData() {
    // Session data for progress tracking (Firebase)
    const recallDurationSeconds = this.recallStartedAtMs
      ? Math.max(0, Math.round((Date.now() - this.recallStartedAtMs) / 1000))
      : 0;

    const perItemSeconds =
      this.studyCards.length > 0 ? Number((recallDurationSeconds / this.studyCards.length).toFixed(1)) : 0;

    const toLabel = (asset: string): string => {
      const parts = (asset || '').split('/');
      const last = parts[parts.length - 1] || '';
      const base = last.replace(/\\.[a-z0-9]+$/i, '');
      return base.replace(/[-_]+/g, ' ').trim() || asset;
    };

    // For Memory Recall: "correct answers" are the studied cards. "patient choice" is whether they selected it.
    const selectedSet = new Set(this.recallCards.filter(c => c.isSelected).map(c => c.emoji));
    const items = this.studyCards.map((emoji) => {
      const picked = selectedSet.has(emoji);
      return {
        correctAnswer: toLabel(emoji),
        selectedAnswer: picked ? 'Selected' : 'Not selected',
        isCorrect: picked,
        durationSeconds: perItemSeconds,
      };
    });

    return {
      category: 'memory-recall-challenge',
      // Canonical fields used by statistics/progress pages
      totalQuestions: this.studyCards.length, // Study Set Size
      correctAnswers: this.score, // Correct Answers
      skipped: 0, // wala tay skip mechanic ani
      totalTime: recallDurationSeconds, // Total Time = recall phase only
      delayedRecallPercent: this.recallPercent, // Delayed Recall %
      falseSelections: this.falseSelections, // False Selections
      retentionRate: this.retentionRate, // Retention Rate
      distractionCompleted: this.distractionCompleted,
      distractionType: this.distractionType,
      timestamp: Date.now(),
      items,

      // Aliases that match the Memory Recall record schema wording exactly
      studySetSize: this.studyCards.length,
      correctAnswersCount: this.score,
      falseSelectionsCount: this.falseSelections,
      totalTimeSeconds: recallDurationSeconds,
    };
  }

  // =============================================================================
  // HELPERS (gigamit sa multiple pages)
  // =============================================================================
  private shuffle<T>(arr: T[]): T[] {
    // Mix order fairly (random shuffle)
    const a = [...arr]; // ayaw mutate ang original array diretso
    // Fisher–Yates shuffle: `i` = gikan ubos padung taas; `j` = random index para i-swap uban `i`
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1)); // random swap partner
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // `message` = text nga ipakita sa `feedbackMessage`; `clearAfterMs` = milliseconds before ma-clear automatically
  private setFeedback(message: string, clearAfterMs: number) {
    // Show message, then auto-clear after X ms
    this.feedbackMessage = message;
    if (this.feedbackTimeoutId !== null) window.clearTimeout(this.feedbackTimeoutId);
    this.feedbackTimeoutId = window.setTimeout(() => {
      this.feedbackMessage = '';
      this.feedbackTimeoutId = null;
    }, clearAfterMs);
  }

  private clearTimers() {
    // Safety: stop any pending timeout
    if (this.feedbackTimeoutId !== null) {
      window.clearTimeout(this.feedbackTimeoutId);
      this.feedbackTimeoutId = null;
    }
  }
}
