import { Component, Input } from '@angular/core';
import { IonicModule, PopoverController } from '@ionic/angular';
import { CommonModule } from '@angular/common';

@Component({
  selector: 'app-account-profile-menu-popover',
  standalone: true,
  imports: [IonicModule, CommonModule],
  template: `
    <div class="account-menu">
      <button type="button" class="account-menu__item" (click)="onEditClicked()">
        <ion-icon name="create-outline" aria-hidden="true"></ion-icon>
        <span>Edit</span>
      </button>
    </div>
  `,
  styles: [
    `
      .account-menu {
        padding: 8px;
        min-width: 140px;
        font-family: 'Poppins', sans-serif;
      }
      .account-menu__item {
        width: 100%;
        border: none;
        border-radius: 12px;
        background: transparent;
        padding: 10px 12px;
        display: flex;
        align-items: center;
        gap: 10px;
        color: var(--app-text);
        font-weight: 600;
        cursor: pointer;
        outline: none;
        box-shadow: none;
        -webkit-tap-highlight-color: transparent;
      }
      .account-menu__item:focus {
        outline: none;
      }
      .account-menu__item:active {
        background: rgba(var(--app-primary-rgb), 0.08);
      }
      .account-menu__item ion-icon {
        color: var(--app-primary);
        font-size: 18px;
      }
    `
  ]
})
export class AccountProfileMenuPopoverComponent {
  @Input() onEdit?: () => void;

  constructor(private popoverCtrl: PopoverController) {}

  async onEditClicked(): Promise<void> {
    try {
      this.onEdit?.();
    } finally {
      await this.popoverCtrl.dismiss();
    }
  }
}

