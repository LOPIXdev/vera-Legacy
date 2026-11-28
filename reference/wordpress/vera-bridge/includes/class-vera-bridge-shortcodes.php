<?php
defined( 'ABSPATH' ) || exit;

class VERA_Bridge_Shortcodes {

	private static $instance = null;

	public static function get_instance() {
		if ( null === self::$instance ) {
			self::$instance = new self();
		}
		return self::$instance;
	}

	private function __construct() {
		add_shortcode( 'vera_dashboard',       [ $this, 'render_vera_dashboard' ] );
		add_shortcode( 'vera_onboarding_form', [ $this, 'render_vera_onboarding_form' ] );
		add_shortcode( 'vera_login_box',       [ $this, 'render_vera_login_box' ] );
		add_action( 'wp_enqueue_scripts', [ $this, 'register_styles' ] );
		add_action( 'template_redirect',  [ $this, 'handle_onboarding_form_post' ] );
	}

	public function register_styles() {
		wp_register_style(
			'vera-bridge-frontend',
			VERA_BRIDGE_PLUGIN_URL . 'assets/css/vera-bridge-dashboard.css',
			[],
			VERA_BRIDGE_VERSION
		);
	}

	// -------------------------------------------------------------------------
	// Form POST handler (fires on template_redirect, before any output)
	// -------------------------------------------------------------------------

	public function handle_onboarding_form_post() {
		if ( empty( $_POST['vera_onboarding_submit'] ) ) {
			return;
		}
		if ( ! is_user_logged_in() ) {
			return;
		}

		if ( ! isset( $_POST['vera_onboarding_nonce'] ) ||
			! wp_verify_nonce( sanitize_text_field( wp_unslash( $_POST['vera_onboarding_nonce'] ) ), 'vera_onboarding_submit' )
		) {
			$this->set_form_error( get_current_user_id(), [ 'Güvenlik doğrulaması başarısız. Lütfen tekrar deneyin.' ] );
			wp_safe_redirect( $this->current_page_url() );
			exit;
		}

		$user    = wp_get_current_user();
		$user_id = (int) $user->ID;

		// phpcs:disable WordPress.Security.NonceVerification.Missing -- nonce verified above
		$raw = [
			'full_name'                 => wp_unslash( $_POST['full_name'] ?? '' ),
			'age'                       => wp_unslash( $_POST['age'] ?? '' ),
			'height_cm'                 => wp_unslash( $_POST['height_cm'] ?? '' ),
			'current_weight_kg'         => wp_unslash( $_POST['current_weight_kg'] ?? '' ),
			'target_weight_kg'          => wp_unslash( $_POST['target_weight_kg'] ?? '' ),
			'goal_type'                 => wp_unslash( $_POST['goal_type'] ?? '' ),
			'activity_level'            => wp_unslash( $_POST['activity_level'] ?? '' ),
			'diet_preferences'          => wp_unslash( $_POST['diet_preferences'] ?? '' ),
			'allergies_or_restrictions' => wp_unslash( $_POST['allergies_or_restrictions'] ?? '' ),
			'typical_meal_pattern'      => wp_unslash( $_POST['typical_meal_pattern'] ?? '' ),
			'sleep_routine'             => wp_unslash( $_POST['sleep_routine'] ?? '' ),
			'whatsapp_number'           => wp_unslash( $_POST['whatsapp_number'] ?? '' ),
			'notes'                     => wp_unslash( $_POST['notes'] ?? '' ),
			'consent'                   => ! empty( $_POST['consent'] ),
		];
		// phpcs:enable

		$existing  = VERA_Bridge_Applications::get_by_wp_user_id( $user_id );
		$is_update = ! empty( $existing );

		$result = VERA_Bridge_Applications::upsert( $user_id, $user->user_email, $raw, 'submitted' );

		if ( is_wp_error( $result ) ) {
			$messages = $result->get_error_messages();
			if ( empty( $messages ) ) {
				$messages = [ 'Başvuru kaydedilemedi. Lütfen tekrar deneyin.' ];
			}
			$this->set_form_error( $user_id, $messages );
			wp_safe_redirect( $this->current_page_url() );
			exit;
		}

		$audit_action = $is_update ? 'application_updated' : 'application_submitted';
		VERA_Bridge_Audit::log( $audit_action, 'application', (string) $result, [ 'status' => 'submitted' ] );

		wp_safe_redirect( add_query_arg( 'vera_applied', '1', $this->current_page_url() ) );
		exit;
	}

	// -------------------------------------------------------------------------
	// [vera_dashboard] shortcode
	// -------------------------------------------------------------------------

	public function render_vera_dashboard( $atts ) {
		wp_enqueue_style( 'vera-bridge-frontend' );

		if ( ! is_user_logged_in() ) {
			$giris_url = $this->get_vera_page_url(
				'vera-giris',
				wp_login_url( home_url( '/vera-panel/' ) )
			);
			return $this->wrap_dashboard(
				'vera-dashboard--locked',
				'<p>' . esc_html__( 'VERA panelini görmek için giriş yapmalısın.', 'vera-bridge' ) . '</p>' .
				'<a class="vera-btn vera-btn--outline" href="' . esc_url( $giris_url ) . '">' .
				esc_html__( 'Giriş Yap', 'vera-bridge' ) . '</a>'
			);
		}

		$user_id = get_current_user_id();

		// Check for existing VERA user mapping
		$mapping = VERA_Bridge_Mappings::get_mapping_by_wp_user_id( $user_id );

		if ( $mapping ) {
			return $this->render_dashboard_mapped( $mapping );
		}

		$application = VERA_Bridge_Applications::get_by_wp_user_id( $user_id );

		if ( ! $application ) {
			return $this->render_dashboard_no_application();
		}

		return $this->render_dashboard_by_status( $application );
	}

	// -------------------------------------------------------------------------
	// Dashboard: mapped user (has vera_user_id)
	// -------------------------------------------------------------------------

	private function render_dashboard_mapped( array $mapping ) {
		$vera_user_id    = sanitize_text_field( $mapping['vera_user_id'] );
		$mapping_status  = sanitize_key( $mapping['mapping_status'] );
		$access_state    = sanitize_key( $mapping['access_state'] );
		$whatsapp_state  = sanitize_key( $mapping['whatsapp_link_state'] );
		$application     = VERA_Bridge_Applications::get_by_wp_user_id( get_current_user_id() );
		$app_status      = $application ? sanitize_key( $application['application_status'] ?? '' ) : '';

		$client         = VERA_Bridge_Client::get_instance();
		$backend_status = $client->get_user_status( $vera_user_id );
		$backend_ok     = is_array( $backend_status ) && ! empty( $backend_status['ok'] );
		$effective_access_state = $backend_ok ? VERA_Bridge_Mappings::map_backend_access_state( $backend_status['access'] ?? [] ) : $access_state;
		$effective_wa_state     = $backend_ok ? VERA_Bridge_Mappings::map_backend_whatsapp_link_state( $backend_status['whatsapp'] ?? [] ) : $whatsapp_state;

		ob_start();
		?>
		<div class="vera-dashboard vera-dashboard--mapped">
			<div class="vera-dashboard__header">
				<h2 class="vera-dashboard__title"><?php esc_html_e( 'VERA Panelin', 'vera-bridge' ); ?></h2>
				<span class="vera-badge vera-badge--<?php echo esc_attr( $mapping_status ); ?>"><?php echo esc_html( VERA_Bridge_Statuses::mapping_label( $mapping_status ) ); ?></span>
			</div>

			<?php if ( ! $backend_ok ) : ?>
				<div class="vera-dashboard__notice vera-dashboard__notice--info">
					<p><?php esc_html_e( 'VERA bağlantısı şu anda doğrulanamadı. Verilerin güvende; panel bağlantısı tekrar denenecek.', 'vera-bridge' ); ?></p>
				</div>
			<?php endif; ?>

			<div class="vera-dashboard__cards">
				<?php if ( $application ) : ?>
					<?php $this->status_card(
						esc_html__( 'Başvuru Durumu', 'vera-bridge' ),
						esc_html( VERA_Bridge_Statuses::application_label( $app_status ) ),
						sanitize_key( $application['application_status'] )
					); ?>
				<?php endif; ?>

				<?php $this->status_card(
					esc_html__( 'VERA Eşleştirme', 'vera-bridge' ),
					esc_html( VERA_Bridge_Statuses::mapping_label( $mapping_status ) ),
					$mapping_status
				); ?>

				<?php $this->status_card(
					esc_html__( 'WhatsApp', 'vera-bridge' ),
					esc_html( VERA_Bridge_Statuses::whatsapp_label( $effective_wa_state ) ),
					$effective_wa_state
				); ?>

				<?php
				$access_label   = VERA_Bridge_Statuses::access_label( $effective_access_state );
				$days_remaining = $backend_ok && isset( $backend_status['access']['daysRemaining'] ) ? (int) $backend_status['access']['daysRemaining'] : null;
				$this->status_card(
					esc_html__( 'Erişim', 'vera-bridge' ),
					esc_html( $access_label ) . ( null !== $days_remaining ? ' (' . esc_html( $days_remaining ) . ' gün)' : '' ),
					$effective_access_state
				);
				?>
			</div>

			<?php if ( in_array( $effective_access_state, [ 'trial_active', 'paid_active' ], true ) ) : ?>
				<div class="vera-dashboard__notice vera-dashboard__notice--success">
					<p><?php esc_html_e( 'VERA verilerin bağlandı.', 'vera-bridge' ); ?></p>
				</div>
			<?php elseif ( 'expired_readonly' === $effective_access_state ) : ?>
				<div class="vera-dashboard__notice vera-dashboard__notice--muted">
					<p><?php esc_html_e( 'Hesabın donduruldu. Verilerin korunuyor; yenileme sonrası tekrar açılacak.', 'vera-bridge' ); ?></p>
				</div>
			<?php elseif ( in_array( $app_status, [ 'code_ready' ], true ) || in_array( $mapping_status, [ 'code_ready' ], true ) ) : ?>
				<div class="vera-dashboard__notice vera-dashboard__notice--info">
					<p><?php esc_html_e( 'Kodun hazır. Kod sana iletildikten sonra WhatsApp’ta VERA’ya göndererek aktivasyonu tamamlayabilirsin.', 'vera-bridge' ); ?></p>
				</div>
			<?php elseif ( in_array( $app_status, [ 'profile_preparing' ], true ) || in_array( $mapping_status, [ 'profile_preparing' ], true ) ) : ?>
				<div class="vera-dashboard__notice vera-dashboard__notice--progress">
					<p><?php esc_html_e( 'VERA profilin kişiselleştiriliyor.', 'vera-bridge' ); ?></p>
				</div>
			<?php elseif ( in_array( $app_status, [ 'submitted', 'in_review' ], true ) || in_array( $mapping_status, [ 'pending', 'pending_backend_validation', 'application_submitted' ], true ) ) : ?>
				<div class="vera-dashboard__notice vera-dashboard__notice--waiting">
					<p><?php esc_html_e( 'Başvurun alındı. VERA profilin incelenmeyi bekliyor.', 'vera-bridge' ); ?></p>
				</div>
			<?php endif; ?>

			<?php $this->render_dashboard_summary_notice(); ?>
		</div>
		<?php
		return ob_get_clean();
	}

	private function status_card( $label, $status_text, $badge_class = 'submitted' ) {
		?>
		<div class="vera-dashboard__card">
			<span class="vera-dashboard__card-label"><?php echo $label; // already escaped ?></span>
			<span class="vera-dashboard__card-status vera-badge vera-badge--<?php echo esc_attr( $badge_class ); ?>"><?php echo $status_text; // already escaped ?></span>
		</div>
		<?php
	}

	private function render_dashboard_no_application() {
		$basvuru_url = $this->get_vera_page_url( 'vera-basvuru', home_url( '/vera-basvuru/' ) );
		ob_start();
		?>
		<div class="vera-dashboard">
			<div class="vera-dashboard__header">
				<h2 class="vera-dashboard__title"><?php esc_html_e( 'VERA Panelin Hazırlanıyor', 'vera-bridge' ); ?></h2>
			</div>
			<div class="vera-dashboard__notice vera-dashboard__notice--info">
				<p><?php esc_html_e( 'VERA panelini açmak için önce kişiselleştirme formunu doldur.', 'vera-bridge' ); ?></p>
			</div>
			<div class="vera-dashboard__cta">
				<a class="vera-btn vera-btn--primary" href="<?php echo esc_url( $basvuru_url ); ?>">
					<?php esc_html_e( 'Kişiselleştirme Formunu Doldur', 'vera-bridge' ); ?>
				</a>
			</div>
			<?php $this->render_dashboard_summary_notice(); ?>
		</div>
		<?php
		return ob_get_clean();
	}

	private function render_dashboard_by_status( array $application ) {
		$status  = sanitize_key( $application['application_status'] ?? 'draft' );
		$payload = VERA_Bridge_Applications::decode_payload( $application['payload_json'] ?? '' );
		$name    = esc_html( $payload['full_name'] ?? '' );

		ob_start();
		?>
		<div class="vera-dashboard vera-dashboard--status-<?php echo esc_attr( $status ); ?>">
			<div class="vera-dashboard__header">
				<?php if ( $name ) : ?>
					<p class="vera-dashboard__greeting"><?php echo esc_html( sprintf( 'Merhaba, %s', $name ) ); ?></p>
				<?php endif; ?>
				<h2 class="vera-dashboard__title"><?php echo esc_html( $this->status_label( $status ) ); ?></h2>
				<span class="vera-badge vera-badge--<?php echo esc_attr( $status ); ?>"><?php echo esc_html( $this->status_badge_text( $status ) ); ?></span>
			</div>

			<?php if ( 'submitted' === $status ) : ?>
				<div class="vera-dashboard__notice vera-dashboard__notice--waiting">
					<p><?php esc_html_e( 'Başvurun alındı. VERA profilin incelenmeyi bekliyor.', 'vera-bridge' ); ?></p>
				</div>
				<div class="vera-dashboard__cards">
					<?php $this->locked_card( 'Başvuru', 'Başvuru Alındı' ); ?>
					<?php $this->locked_card( 'WhatsApp Aktivasyonu', 'Bekleniyor' ); ?>
					<?php $this->locked_card( 'Kişisel Veriler', 'Kod aktif olunca açılacak' ); ?>
				</div>

			<?php elseif ( 'in_review' === $status ) : ?>
				<div class="vera-dashboard__notice vera-dashboard__notice--info">
					<p><?php esc_html_e( 'Başvurun alındı. VERA profilin inceleniyor.', 'vera-bridge' ); ?></p>
				</div>
				<div class="vera-dashboard__cards">
					<?php $this->locked_card( 'Başvuru', 'İnceleniyor' ); ?>
					<?php $this->locked_card( 'WhatsApp Aktivasyonu', 'Bekleniyor' ); ?>
					<?php $this->locked_card( 'Kişisel Veriler', 'Kod aktif olunca açılacak' ); ?>
				</div>

			<?php elseif ( 'profile_preparing' === $status ) : ?>
				<div class="vera-dashboard__notice vera-dashboard__notice--progress">
					<p><?php esc_html_e( 'VERA profilin kişiselleştiriliyor.', 'vera-bridge' ); ?></p>
				</div>
				<div class="vera-dashboard__cards">
					<?php $this->locked_card( 'Başvuru', 'Profil Hazırlanıyor' ); ?>
					<?php $this->locked_card( 'WhatsApp Aktivasyonu', 'Yakında' ); ?>
					<?php $this->locked_card( 'Kişisel Veriler', 'Kod aktif olunca açılacak' ); ?>
				</div>

			<?php elseif ( 'code_ready' === $status ) : ?>
				<div class="vera-dashboard__notice vera-dashboard__notice--success">
					<p><?php esc_html_e( 'Kodun hazır. Kod sana iletildikten sonra WhatsApp’ta VERA’ya göndererek aktivasyonu tamamlayabilirsin.', 'vera-bridge' ); ?></p>
				</div>
				<div class="vera-dashboard__cards">
					<?php $this->locked_card( 'Başvuru', 'Kod Hazır' ); ?>
					<?php $this->locked_card( 'WhatsApp Aktivasyonu', 'Kod bekleniyor' ); ?>
					<?php $this->locked_card( 'Kişisel Veriler', 'Aktivasyon sonrası açılacak' ); ?>
				</div>

			<?php elseif ( 'rejected' === $status ) : ?>
				<div class="vera-dashboard__notice vera-dashboard__notice--error">
					<p><?php esc_html_e( 'Başvurun şu an onaylanmadı. Daha fazla bilgi için bizimle iletişime geçebilirsin.', 'vera-bridge' ); ?></p>
				</div>

			<?php elseif ( 'archived' === $status ) : ?>
				<div class="vera-dashboard__notice vera-dashboard__notice--muted">
					<p><?php esc_html_e( 'Bu başvuru arşivlenmiş durumda. Yeniden başvuru için destek ekibiyle iletişime geç.', 'vera-bridge' ); ?></p>
				</div>

			<?php else : ?>
				<div class="vera-dashboard__notice vera-dashboard__notice--waiting">
					<p><?php esc_html_e( 'Başvurun alındı, işleme koyulacak.', 'vera-bridge' ); ?></p>
				</div>
			<?php endif; ?>

			<?php $this->render_dashboard_summary_notice(); ?>
		</div>
		<?php
		return ob_get_clean();
	}

	// -------------------------------------------------------------------------
	// [vera_onboarding_form] shortcode
	// -------------------------------------------------------------------------

	public function render_vera_onboarding_form( $atts ) {
		wp_enqueue_style( 'vera-bridge-frontend' );

		if ( ! is_user_logged_in() ) {
			$giris_url = $this->get_vera_page_url(
				'vera-giris',
				wp_login_url( home_url( '/vera-basvuru/' ) )
			);
			ob_start();
			?>
			<div class="vera-form-notice vera-form-notice--locked">
				<p><?php esc_html_e( 'VERA kişiselleştirme formunu doldurmak için giriş yapmalısın.', 'vera-bridge' ); ?></p>
				<a class="vera-btn vera-btn--outline" href="<?php echo esc_url( $giris_url ); ?>">
					<?php esc_html_e( 'Giriş Yap', 'vera-bridge' ); ?>
				</a>
			</div>
			<?php
			return ob_get_clean();
		}

		$user_id     = get_current_user_id();
		$application = VERA_Bridge_Applications::get_by_wp_user_id( $user_id );

		$show_success = isset( $_GET['vera_applied'] ) && '1' === $_GET['vera_applied']; // phpcs:ignore WordPress.Security.NonceVerification.Recommended

		$form_errors = $this->get_and_clear_form_errors( $user_id );

		if ( $application && empty( $form_errors ) && ! $show_success ) {
			return $this->render_form_submitted( $application );
		}

		return $this->render_form_new( wp_get_current_user(), $application, $form_errors, $show_success );
	}

	private function render_form_submitted( array $application ) {
		$status  = sanitize_key( $application['application_status'] ?? 'submitted' );
		$payload = VERA_Bridge_Applications::decode_payload( $application['payload_json'] ?? '' );

		ob_start();
		?>
		<div class="vera-form-submitted">
			<div class="vera-form-notice vera-form-notice--success">
				<strong><?php esc_html_e( 'Başvurun alındı.', 'vera-bridge' ); ?></strong>
				<span class="vera-badge vera-badge--<?php echo esc_attr( $status ); ?>"><?php echo esc_html( $this->status_badge_text( $status ) ); ?></span>
			</div>
			<div class="vera-form-summary">
				<h3><?php esc_html_e( 'Başvuru Özeti', 'vera-bridge' ); ?></h3>
				<table class="vera-summary-table">
					<tbody>
						<tr><th><?php esc_html_e( 'Ad Soyad', 'vera-bridge' ); ?></th><td><?php echo esc_html( $payload['full_name'] ?? '—' ); ?></td></tr>
						<tr><th><?php esc_html_e( 'Yaş', 'vera-bridge' ); ?></th><td><?php echo esc_html( $payload['age'] ?? '—' ); ?></td></tr>
						<tr><th><?php esc_html_e( 'Boy (cm)', 'vera-bridge' ); ?></th><td><?php echo esc_html( $payload['height_cm'] ?? '—' ); ?></td></tr>
						<tr><th><?php esc_html_e( 'Mevcut Kilo (kg)', 'vera-bridge' ); ?></th><td><?php echo esc_html( $payload['current_weight_kg'] ?? '—' ); ?></td></tr>
						<tr><th><?php esc_html_e( 'Hedef Kilo (kg)', 'vera-bridge' ); ?></th><td><?php echo esc_html( $payload['target_weight_kg'] ?? '—' ); ?></td></tr>
						<tr><th><?php esc_html_e( 'Hedef', 'vera-bridge' ); ?></th><td><?php echo esc_html( $this->goal_label( $payload['goal_type'] ?? '' ) ); ?></td></tr>
						<tr><th><?php esc_html_e( 'Aktivite Seviyesi', 'vera-bridge' ); ?></th><td><?php echo esc_html( $this->activity_label( $payload['activity_level'] ?? '' ) ); ?></td></tr>
					</tbody>
				</table>
				<p class="vera-form-note"><?php esc_html_e( 'Başvurun incelendikten sonra durumu güncellenecek.', 'vera-bridge' ); ?></p>
			</div>
		</div>
		<?php
		return ob_get_clean();
	}

	private function render_form_new( $user, $existing_app, array $form_errors, $show_success ) {
		$payload = $existing_app ? VERA_Bridge_Applications::decode_payload( $existing_app['payload_json'] ?? '' ) : [];

		ob_start();
		?>
		<div class="vera-form-wrap" id="vera-onboarding-form">

			<?php if ( $show_success ) : ?>
				<div class="vera-form-notice vera-form-notice--success">
					<p><?php esc_html_e( 'Başvurun başarıyla alındı! Kısa süre içinde incelenecek.', 'vera-bridge' ); ?></p>
				</div>
			<?php endif; ?>

			<?php if ( ! empty( $form_errors ) ) : ?>
				<div class="vera-form-notice vera-form-notice--error">
					<ul>
						<?php foreach ( $form_errors as $err ) : ?>
							<li><?php echo esc_html( $err ); ?></li>
						<?php endforeach; ?>
					</ul>
				</div>
			<?php endif; ?>

			<form class="vera-form" method="post" action="">
				<?php wp_nonce_field( 'vera_onboarding_submit', 'vera_onboarding_nonce' ); ?>
				<input type="hidden" name="vera_onboarding_submit" value="1">

				<h3 class="vera-form__section-title"><?php esc_html_e( 'Kişisel Bilgiler', 'vera-bridge' ); ?></h3>

				<div class="vera-form__row">
					<label class="vera-form__label" for="vera_full_name">
						<?php esc_html_e( 'Ad Soyad', 'vera-bridge' ); ?> <span class="vera-form__required">*</span>
					</label>
					<input class="vera-form__input" type="text" id="vera_full_name" name="full_name"
						value="<?php echo esc_attr( $payload['full_name'] ?? '' ); ?>" required maxlength="120">
				</div>

				<div class="vera-form__row vera-form__row--cols3">
					<div>
						<label class="vera-form__label" for="vera_age">
							<?php esc_html_e( 'Yaş', 'vera-bridge' ); ?> <span class="vera-form__required">*</span>
						</label>
						<input class="vera-form__input" type="number" id="vera_age" name="age"
							value="<?php echo esc_attr( $payload['age'] ?? '' ); ?>" min="13" max="100" required>
					</div>
					<div>
						<label class="vera-form__label" for="vera_height">
							<?php esc_html_e( 'Boy (cm)', 'vera-bridge' ); ?> <span class="vera-form__required">*</span>
						</label>
						<input class="vera-form__input" type="number" id="vera_height" name="height_cm"
							value="<?php echo esc_attr( $payload['height_cm'] ?? '' ); ?>" min="100" max="230" required>
					</div>
					<div>
						<label class="vera-form__label" for="vera_weight">
							<?php esc_html_e( 'Mevcut Kilo (kg)', 'vera-bridge' ); ?> <span class="vera-form__required">*</span>
						</label>
						<input class="vera-form__input" type="number" id="vera_weight" name="current_weight_kg"
							value="<?php echo esc_attr( $payload['current_weight_kg'] ?? '' ); ?>" min="30" max="250" required>
					</div>
				</div>

				<div class="vera-form__row vera-form__row--cols2">
					<div>
						<label class="vera-form__label" for="vera_target_weight">
							<?php esc_html_e( 'Hedef Kilo (kg)', 'vera-bridge' ); ?> <span class="vera-form__required">*</span>
						</label>
						<input class="vera-form__input" type="number" id="vera_target_weight" name="target_weight_kg"
							value="<?php echo esc_attr( $payload['target_weight_kg'] ?? '' ); ?>" min="30" max="250" required>
					</div>
					<div>
						<label class="vera-form__label" for="vera_goal">
							<?php esc_html_e( 'Hedef Türü', 'vera-bridge' ); ?> <span class="vera-form__required">*</span>
						</label>
						<select class="vera-form__select" id="vera_goal" name="goal_type" required>
							<option value=""><?php esc_html_e( '— Seçin —', 'vera-bridge' ); ?></option>
							<?php
							$goals = [
								'lose_weight'     => 'Kilo vermek',
								'maintain_weight' => 'Kiloyu korumak',
								'gain_weight'     => 'Kilo almak',
								'improve_habits'  => 'Alışkanlıkları geliştirmek',
							];
							$sel_goal = $payload['goal_type'] ?? '';
							foreach ( $goals as $val => $label ) :
							?>
								<option value="<?php echo esc_attr( $val ); ?>" <?php selected( $sel_goal, $val ); ?>>
									<?php echo esc_html( $label ); ?>
								</option>
							<?php endforeach; ?>
						</select>
					</div>
				</div>

				<div class="vera-form__row">
					<label class="vera-form__label"><?php esc_html_e( 'Aktivite Seviyesi', 'vera-bridge' ); ?> <span class="vera-form__required">*</span></label>
					<div class="vera-form__radio-group">
						<?php
						$activities = [ 'low' => 'Düşük', 'medium' => 'Orta', 'high' => 'Yüksek' ];
						$sel_act = $payload['activity_level'] ?? '';
						foreach ( $activities as $val => $label ) :
						?>
							<label class="vera-form__radio-label">
								<input type="radio" name="activity_level" value="<?php echo esc_attr( $val ); ?>" <?php checked( $sel_act, $val ); ?> required>
								<?php echo esc_html( $label ); ?>
							</label>
						<?php endforeach; ?>
					</div>
				</div>

				<h3 class="vera-form__section-title"><?php esc_html_e( 'Beslenme & Yaşam Alışkanlıkları', 'vera-bridge' ); ?></h3>

				<div class="vera-form__row">
					<label class="vera-form__label" for="vera_diet"><?php esc_html_e( 'Beslenme Tercihleri', 'vera-bridge' ); ?></label>
					<textarea class="vera-form__textarea" id="vera_diet" name="diet_preferences" rows="3" maxlength="1000"><?php echo esc_textarea( $payload['diet_preferences'] ?? '' ); ?></textarea>
					<span class="vera-form__hint"><?php esc_html_e( 'Vejetaryen, vegan, glutensiz vb.', 'vera-bridge' ); ?></span>
				</div>

				<div class="vera-form__row">
					<label class="vera-form__label" for="vera_allergies"><?php esc_html_e( 'Alerji / Kısıtlamalar', 'vera-bridge' ); ?></label>
					<textarea class="vera-form__textarea" id="vera_allergies" name="allergies_or_restrictions" rows="2" maxlength="500"><?php echo esc_textarea( $payload['allergies_or_restrictions'] ?? '' ); ?></textarea>
				</div>

				<div class="vera-form__row">
					<label class="vera-form__label" for="vera_meal_pattern"><?php esc_html_e( 'Tipik Öğün Düzeni', 'vera-bridge' ); ?></label>
					<textarea class="vera-form__textarea" id="vera_meal_pattern" name="typical_meal_pattern" rows="3" maxlength="1000"><?php echo esc_textarea( $payload['typical_meal_pattern'] ?? '' ); ?></textarea>
					<span class="vera-form__hint"><?php esc_html_e( 'Kaç öğün yediğini, atlanan öğünleri vb. yazabilirsin.', 'vera-bridge' ); ?></span>
				</div>

				<div class="vera-form__row">
					<label class="vera-form__label" for="vera_sleep"><?php esc_html_e( 'Uyku Düzeni', 'vera-bridge' ); ?></label>
					<textarea class="vera-form__textarea" id="vera_sleep" name="sleep_routine" rows="2" maxlength="500"><?php echo esc_textarea( $payload['sleep_routine'] ?? '' ); ?></textarea>
					<span class="vera-form__hint"><?php esc_html_e( 'Ortalama uyku saatin, uyku düzeni sorunların vb.', 'vera-bridge' ); ?></span>
				</div>

				<h3 class="vera-form__section-title"><?php esc_html_e( 'İletişim & Notlar', 'vera-bridge' ); ?></h3>

				<div class="vera-form__row">
					<label class="vera-form__label" for="vera_whatsapp"><?php esc_html_e( 'WhatsApp Numarası (opsiyonel)', 'vera-bridge' ); ?></label>
					<input class="vera-form__input" type="text" id="vera_whatsapp" name="whatsapp_number"
						value="<?php echo esc_attr( $payload['whatsapp_number'] ?? '' ); ?>" maxlength="30" placeholder="+90 5xx xxx xx xx">
					<span class="vera-form__hint"><?php esc_html_e( 'VERA WhatsApp bot bağlantısı için kullanılacak numara.', 'vera-bridge' ); ?></span>
				</div>

				<div class="vera-form__row">
					<label class="vera-form__label" for="vera_notes"><?php esc_html_e( 'Ek Notlar', 'vera-bridge' ); ?></label>
					<textarea class="vera-form__textarea" id="vera_notes" name="notes" rows="3" maxlength="2000"><?php echo esc_textarea( $payload['notes'] ?? '' ); ?></textarea>
				</div>

				<div class="vera-form__row vera-form__row--consent">
					<label class="vera-form__checkbox-label">
						<input type="checkbox" name="consent" value="1" <?php checked( ! empty( $payload['consent'] ) ); ?> required>
						<?php esc_html_e( 'Girdiğim bilgilerin VERA tarafından profil oluşturma amacıyla kullanılmasını kabul ediyorum.', 'vera-bridge' ); ?>
						<span class="vera-form__required">*</span>
					</label>
				</div>

				<div class="vera-form__row vera-form__row--submit">
					<button class="vera-form__submit" type="submit">
						<?php esc_html_e( 'Başvuruyu Gönder', 'vera-bridge' ); ?>
					</button>
				</div>
			</form>
		</div>
		<?php
		return ob_get_clean();
	}

	// -------------------------------------------------------------------------
	// [vera_login_box] shortcode
	// -------------------------------------------------------------------------

	public function render_vera_login_box( $atts ) {
		wp_enqueue_style( 'vera-bridge-frontend' );

		if ( ! is_user_logged_in() ) {
			$panel_url = $this->get_vera_page_url( 'vera-panel', home_url( '/vera-panel/' ) );
			$login_url = wp_login_url( $panel_url );
			$reg_open  = (bool) get_option( 'users_can_register' );

			ob_start();
			?>
			<div class="vera-login-box">
				<h2 class="vera-login-box__title"><?php esc_html_e( 'VERA Hesabına Giriş Yap', 'vera-bridge' ); ?></h2>
				<div class="vera-login-box__desc">
					<p><?php esc_html_e( 'VERA kişiselleştirme formunu doldurmak ve panelinize erişmek için WordPress hesabınızla giriş yapmanız gerekmektedir.', 'vera-bridge' ); ?></p>
				</div>
				<div class="vera-login-box__actions">
					<a class="vera-btn vera-btn--primary" href="<?php echo esc_url( $login_url ); ?>">
						<?php esc_html_e( 'Giriş Yap', 'vera-bridge' ); ?>
					</a>
				</div>
				<?php if ( ! $reg_open ) : ?>
				<div class="vera-login-box__notice">
					<p><?php esc_html_e( 'VERA şu anda davet/onay akışıyla kullanıma açılıyor. Hesabınız oluşturulduysa giriş yapabilirsiniz.', 'vera-bridge' ); ?></p>
				</div>
				<?php endif; ?>
			</div>
			<?php
			return ob_get_clean();
		}

		$user        = wp_get_current_user();
		$panel_url   = $this->get_vera_page_url( 'vera-panel',   home_url( '/vera-panel/' ) );
		$basvuru_url = $this->get_vera_page_url( 'vera-basvuru', home_url( '/vera-basvuru/' ) );
		$display     = $user->display_name ?: $user->user_email;

		ob_start();
		?>
		<div class="vera-login-box vera-login-box--loggedin">
			<div class="vera-login-box__status">
				<span class="vera-badge vera-badge--code_ready"><?php esc_html_e( 'Giriş Yapıldı', 'vera-bridge' ); ?></span>
				<span class="vera-login-box__name"><?php echo esc_html( $display ); ?></span>
			</div>
			<div class="vera-login-box__desc">
				<p><?php esc_html_e( 'Giriş yapıldı. VERA paneline veya kişiselleştirme formuna geçebilirsiniz.', 'vera-bridge' ); ?></p>
			</div>
			<div class="vera-login-box__actions">
				<a class="vera-btn vera-btn--primary" href="<?php echo esc_url( $panel_url ); ?>">
					<?php esc_html_e( 'VERA Panelim', 'vera-bridge' ); ?>
				</a>
				<a class="vera-btn vera-btn--outline" href="<?php echo esc_url( $basvuru_url ); ?>">
					<?php esc_html_e( 'Kişiselleştirme Formu', 'vera-bridge' ); ?>
				</a>
			</div>
		</div>
		<?php
		return ob_get_clean();
	}

	// -------------------------------------------------------------------------
	// Dashboard card helpers
	// -------------------------------------------------------------------------

	private function locked_card( $label, $status_text ) {
		?>
		<div class="vera-dashboard__card vera-dashboard__card--locked">
			<span class="vera-dashboard__card-label"><?php echo esc_html( $label ); ?></span>
			<span class="vera-dashboard__card-status"><?php echo esc_html( $status_text ); ?></span>
			<span class="vera-dashboard__card-lock">&#128274;</span>
		</div>
		<?php
	}

	private function wrap_dashboard( $extra_class, $inner_html ) {
		return '<div class="vera-dashboard ' . esc_attr( $extra_class ) . '">' . $inner_html . '</div>';
	}

	// -------------------------------------------------------------------------
	// Label helpers
	// -------------------------------------------------------------------------

	private function render_dashboard_summary_notice() {
		?>
		<div class="vera-dashboard__notice vera-dashboard__notice--muted">
			<p><?php esc_html_e( 'Bu panel şu anda özet seviyesinde. Detaylı grafikler sonraki web adımında açılacak.', 'vera-bridge' ); ?></p>
		</div>
		<?php
	}

	private function status_label( $status ) {
		$labels = [
			'draft'              => 'VERA Panelin Hazırlanıyor',
			'submitted'          => 'Başvurun Alındı',
			'in_review'          => 'Başvurun İnceleniyor',
			'profile_preparing'  => 'VERA Profilin Kişiselleştiriliyor',
			'code_ready'         => 'VERA Kodun Hazır',
			'rejected'           => 'Başvurun Onaylanmadı',
			'archived'           => 'Başvurun Arşivlendi',
		];
		return $labels[ $status ] ?? 'VERA Panelin';
	}

	private function status_badge_text( $status ) {
		return VERA_Bridge_Statuses::application_label( $status );
	}

	private function goal_label( $goal ) {
		$labels = [
			'lose_weight'     => 'Kilo vermek',
			'maintain_weight' => 'Kiloyu korumak',
			'gain_weight'     => 'Kilo almak',
			'improve_habits'  => 'Alışkanlıkları geliştirmek',
		];
		return $labels[ $goal ] ?? $goal;
	}

	private function activity_label( $level ) {
		$labels = [ 'low' => 'Düşük', 'medium' => 'Orta', 'high' => 'Yüksek' ];
		return $labels[ $level ] ?? $level;
	}

	// -------------------------------------------------------------------------
	// Page URL helper
	// -------------------------------------------------------------------------

	private function get_vera_page_url( $slug, $fallback = null ) {
		$page = get_page_by_path( $slug );
		if ( $page && 'publish' === $page->post_status ) {
			return get_permalink( $page->ID );
		}
		return $fallback;
	}

	// -------------------------------------------------------------------------
	// Flash message helpers (user-scoped transients, 2 min TTL)
	// -------------------------------------------------------------------------

	private function set_form_error( $user_id, array $messages ) {
		set_transient( 'vera_form_err_' . absint( $user_id ), $messages, 120 );
	}

	private function get_and_clear_form_errors( $user_id ) {
		$key    = 'vera_form_err_' . absint( $user_id );
		$errors = get_transient( $key );
		if ( $errors ) {
			delete_transient( $key );
			return (array) $errors;
		}
		return [];
	}

	// -------------------------------------------------------------------------
	// URL helper
	// -------------------------------------------------------------------------

	private function current_page_url() {
		$raw = home_url( wp_unslash( $_SERVER['REQUEST_URI'] ?? '/' ) );
		return remove_query_arg( [ 'vera_applied' ], $raw );
	}
}
