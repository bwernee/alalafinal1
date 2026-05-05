import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';

import { IonicModule } from '@ionic/angular';

import { SharedModule } from '../../shared/shared.module';
import { AccountProfilePageRoutingModule } from './account-profile-routing.module';
import { AccountProfilePage } from './account-profile.page';
import { AccountProfileMenuPopoverComponent } from './account-profile-menu-popover.component';

@NgModule({
  imports: [
    CommonModule,
    FormsModule,
    IonicModule,
    SharedModule,
    AccountProfilePageRoutingModule,
    AccountProfileMenuPopoverComponent
  ],
  declarations: [AccountProfilePage]
})
export class AccountProfilePageModule {}

