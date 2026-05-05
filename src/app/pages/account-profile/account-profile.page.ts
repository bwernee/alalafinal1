import { Component, OnInit } from '@angular/core';
import { Location } from '@angular/common';
import { LoadingController, PopoverController } from '@ionic/angular';
import { FirebaseService } from '../../services/firebase.service';
import { MediaService } from '../../services/media.service';
import { AppToastService } from '../../services/app-toast.service';
import { AccountProfileMenuPopoverComponent } from './account-profile-menu-popover.component';

type AccountRole = 'patient' | 'caregiver' | 'standard' | 'family_member' | undefined;

interface AccountProfileData {
  email: string;
  createdAt: string;
  name?: string;
  photo?: string;
  role?: AccountRole;
  caregiverInfo?: {
    name: string;
    contactEmail?: string;
    contactPhone?: string;
  };
}

const MAX_PROFILE_PHOTO_BYTES = 900_000;

@Component({
  selector: 'app-account-profile',
  templateUrl: './account-profile.page.html',
  styleUrls: ['./account-profile.page.scss'],
  standalone: false
})
export class AccountProfilePage implements OnInit {
  displayName = '';
  email = '';
  photoUrl = '';
  role: AccountRole = undefined;
  phone = '';
  accountCreated: Date | null = null;

  isEditing = false;
  editFirstName = '';
  editLastName = '';
  editEmail = '';
  editPhone = '';
  editPhotoUrl = '';
  isSaving = false;
  showEditPhotoMenu = false;

  constructor(
    private location: Location,
    private firebaseService: FirebaseService,
    private mediaService: MediaService,
    private popoverCtrl: PopoverController,
    private loadingCtrl: LoadingController,
    private appToast: AppToastService
  ) {}

  ngOnInit(): void {
    void this.loadProfile();
  }

  get roleLabel(): string {
    if (this.role === 'family_member') return 'Trusted Family';
    if (this.role === 'caregiver' || this.role === 'standard') return 'Caregiver';
    if (this.role === 'patient') return 'Patient';
    return 'Account';
  }

  get subtitle(): string {
    return this.role === 'family_member' ? 'Trusted family profile' : 'Caregiver profile';
  }

  goBack(): void {
    this.location.back();
  }

  async openMenu(ev: Event): Promise<void> {
    const popover = await this.popoverCtrl.create({
      component: AccountProfileMenuPopoverComponent,
      event: ev,
      translucent: true,
      cssClass: 'app-popover-sheet',
      componentProps: {
        onEdit: () => this.startInlineEdit()
      }
    });
    await popover.present();
  }

  startInlineEdit(): void {
    this.isEditing = true;
    const split = this.splitPersonName(this.displayName);
    this.editFirstName = split.firstName;
    this.editLastName = split.lastName;
    this.editEmail = this.email;
    this.editPhone = this.phone;
    this.editPhotoUrl = this.photoUrl;
    this.showEditPhotoMenu = false;
  }

  cancelInlineEdit(): void {
    if (this.isSaving) return;
    this.isEditing = false;
    this.showEditPhotoMenu = false;
  }

  toggleEditPhotoMenu(ev: Event): void {
    try { ev.stopPropagation(); } catch {}
    if (!this.isEditing) return;
    this.showEditPhotoMenu = !this.showEditPhotoMenu;
  }

  closeEditPhotoMenu(): void {
    this.showEditPhotoMenu = false;
  }

  async pickPhotoFromCamera(): Promise<void> {
    try {
      this.closeEditPhotoMenu();
      const dataUrl = await this.mediaService.takePhoto();
      this.editPhotoUrl = await this.compressPhotoForProfile(dataUrl);
      this.photoUrl = this.editPhotoUrl;
    } catch (e: any) {
      await this.appToast.show(e?.message || 'Failed to take photo', { color: 'danger' });
    }
  }

  async pickPhotoFromGallery(): Promise<void> {
    try {
      this.closeEditPhotoMenu();
      const dataUrl = await this.mediaService.chooseFromGallery();
      this.editPhotoUrl = await this.compressPhotoForProfile(dataUrl);
      this.photoUrl = this.editPhotoUrl;
    } catch (e: any) {
      await this.appToast.show(e?.message || 'Failed to select photo', { color: 'danger' });
    }
  }

  async saveEdits(): Promise<void> {
    const firstName = (this.editFirstName || '').trim();
    const lastName = (this.editLastName || '').trim();
    const name = [firstName, lastName].filter(Boolean).join(' ').trim();
    if (!name) {
      await this.appToast.show('Please enter your name.', { color: 'danger' });
      return;
    }

    this.isSaving = true;
    const loading = await this.loadingCtrl.create({ message: 'Saving...' });
    await loading.present();

    try {
      const email = (this.editEmail || '').trim();
      const phone = (this.editPhone || '').trim();
      let photo = (this.editPhotoUrl || '').trim();

      // If the user selected a new image, upload it to Firebase Storage and store a URL in Firestore.
      if (photo.startsWith('data:image/')) {
        photo = await this.firebaseService.updateAccountProfilePhoto(photo);
      }

      await this.firebaseService.updateUserProfile({
        name,
        photo: photo || undefined,
        caregiverInfo: {
          name,
          contactEmail: email || undefined,
          contactPhone: phone || undefined,
        }
      });

      await this.appToast.show('Profile updated successfully!', { color: 'success' });
      this.isEditing = false;
      this.showEditPhotoMenu = false;
      await this.loadProfile();
    } catch (e: any) {
      await this.appToast.show(e?.message || 'Failed to save profile.', { color: 'danger' });
    } finally {
      this.isSaving = false;
      await loading.dismiss();
    }
  }

  private async loadProfile(): Promise<void> {
    try {
      const profile = (await this.firebaseService.getUserProfile()) as AccountProfileData | null;
      if (!profile) return;

      this.email = profile.caregiverInfo?.contactEmail || profile.email || '';
      this.role = profile.role;
      this.photoUrl = profile.photo || '';

      this.displayName = profile.caregiverInfo?.name || profile.name || profile.email || '';
      this.phone = profile.caregiverInfo?.contactPhone || '';
      this.accountCreated = profile.createdAt ? new Date(profile.createdAt) : null;
    } catch (e) {
      console.warn('AccountProfile loadProfile:', e);
    }
  }

  private splitPersonName(full: string): { firstName: string; lastName: string } {
    const raw = (full || '').trim();
    if (!raw) return { firstName: '', lastName: '' };
    if (raw.includes(',')) {
      const [last, first] = raw.split(',').map((s) => s.trim());
      return { firstName: first || '', lastName: last || '' };
    }
    const parts = raw.split(/\s+/).filter(Boolean);
    if (parts.length === 1) return { firstName: parts[0], lastName: '' };
    return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
  }

  private dataUrlByteLength(dataUrl: string): number {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) return new Blob([dataUrl]).size;
    const b64 = dataUrl.slice(comma + 1);
    const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
    return Math.floor((b64.length * 3) / 4) - pad;
  }

  private async compressPhotoForProfile(dataUrl: string): Promise<string> {
    if (!dataUrl) return dataUrl;
    if (this.dataUrlByteLength(dataUrl) <= MAX_PROFILE_PHOTO_BYTES) return dataUrl;

    const reencode = async (quality: number, maxW: number): Promise<string> => {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Invalid image'));
        el.src = dataUrl;
      });

      const scale = Math.min(1, maxW / Math.max(img.width || 1, img.height || 1));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas not supported');
      ctx.drawImage(img, 0, 0, w, h);
      return canvas.toDataURL('image/jpeg', quality);
    };

    let best = dataUrl;
    let quality = 0.86;
    let maxW = 900;

    for (let i = 0; i < 8; i++) {
      const next = await reencode(quality, maxW);
      best = next;
      if (this.dataUrlByteLength(next) <= MAX_PROFILE_PHOTO_BYTES) return next;
      quality = Math.max(0.5, quality - 0.08);
      maxW = Math.max(520, Math.round(maxW * 0.88));
    }

    return best;
  }
}

