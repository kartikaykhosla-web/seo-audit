import { Component } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { environment } from '../environments/environment';

interface ValidationResponse {
  reportId: string;
  summary: any;
  reportUrl: string;
  reportHtmlUrl: string;
}

@Component({
  selector: 'app-root',
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.scss']
})
export class AppComponent {
  targets = '';
  maxUrlsPerSite = 20;
  showAllowedProperties = true;
  loading = false;
  error = '';
  summary: any = null;
  reportHtmlUrl: SafeResourceUrl | null = null;

  constructor(private http: HttpClient, private sanitizer: DomSanitizer) {}

  runValidation() {
    this.error = '';
    this.summary = null;
    this.reportHtmlUrl = null;

    const targets = this.targets
      .split(/\n|,/)
      .map((value) => value.trim())
      .filter(Boolean);

    if (!targets.length) {
      this.error = 'Please enter at least one domain, sitemap URL, or page URL.';
      return;
    }

    this.loading = true;
    this.http
      .post<ValidationResponse>(`${environment.apiBaseUrl}/validate`, {
        targets,
        maxUrlsPerSite: this.maxUrlsPerSite,
        showAllowedProperties: this.showAllowedProperties
      })
      .subscribe({
        next: (response) => {
          this.summary = response.summary;
          const base = environment.apiBaseUrl.replace(/\/$/, '');
          const reportUrl = response.reportHtmlUrl.startsWith('http')
            ? response.reportHtmlUrl
            : `${base}${response.reportHtmlUrl}`;
          this.reportHtmlUrl = this.sanitizer.bypassSecurityTrustResourceUrl(reportUrl);
          this.loading = false;
        },
        error: () => {
          this.error = 'Validation failed. Please try again.';
          this.loading = false;
        }
      });
  }
}
