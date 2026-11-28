<?php
defined( 'ABSPATH' ) || exit;

class VERA_Bridge_Admin {

	private static $instance = null;
	const OPTION_ENABLE_TRIAL_CODE_GENERATION = 'vera_bridge_enable_trial_code_generation';

	public static function get_instance() {
		if ( null === self::$instance ) {
			self::$instance = new self();
		}
		return self::$instance;
	}

	private function __construct() {
		add_option( self::OPTION_ENABLE_TRIAL_CODE_GENERATION, '0', '', false );
		add_action( 'admin_menu',              [ $this, 'register_menus' ] );
		add_action( 'admin_enqueue_scripts',   [ $this, 'enqueue_styles' ] );
		add_action( 'admin_post_vera_update_application',  [ $this, 'handle_application_update' ] );
		add_action( 'admin_post_vera_save_mapping',        [ $this, 'handle_save_mapping' ] );
		add_action( 'admin_post_vera_sync_mapping',        [ $this, 'handle_sync_mapping' ] );
		add_action( 'admin_post_vera_save_settings',       [ $this, 'handle_save_settings' ] );
		add_action( 'admin_post_vera_test_connection',     [ $this, 'handle_test_connection' ] );
	}

	public function enqueue_styles( $hook ) {
		if ( strpos( $hook, 'vera-bridge' ) === false ) {
			return;
		}
		wp_enqueue_style(
			'vera-bridge-admin',
			VERA_BRIDGE_PLUGIN_URL . 'assets/css/vera-bridge-admin.css',
			[],
			VERA_BRIDGE_VERSION
		);
	}

	public function register_menus() {
		add_menu_page(
			esc_html__( 'VERA Bridge', 'vera-bridge' ),
			esc_html__( 'VERA Bridge', 'vera-bridge' ),
			'vera_view_admin_panel',
			'vera-bridge',
			[ $this, 'render_overview_page' ],
			'dashicons-shield',
			58
		);

		add_submenu_page(
			'vera-bridge',
			esc_html__( 'Overview', 'vera-bridge' ),
			esc_html__( 'Overview', 'vera-bridge' ),
			'vera_view_admin_panel',
			'vera-bridge',
			[ $this, 'render_overview_page' ]
		);

		add_submenu_page(
			'vera-bridge',
			esc_html__( 'Pages', 'vera-bridge' ),
			esc_html__( 'Pages', 'vera-bridge' ),
			'vera_view_admin_panel',
			'vera-bridge-pages',
			[ $this, 'render_pages_page' ]
		);

		add_submenu_page(
			'vera-bridge',
			esc_html__( 'User Mappings', 'vera-bridge' ),
			esc_html__( 'User Mappings', 'vera-bridge' ),
			'vera_manage_users',
			'vera-bridge-mappings',
			[ $this, 'render_mappings_page' ]
		);

		add_submenu_page(
			'vera-bridge',
			esc_html__( 'Applications', 'vera-bridge' ),
			esc_html__( 'Applications', 'vera-bridge' ),
			'vera_manage_users',
			'vera-bridge-applications',
			[ $this, 'render_applications_page' ]
		);

		add_submenu_page(
			'vera-bridge',
			esc_html__( 'Audit Log', 'vera-bridge' ),
			esc_html__( 'Audit Log', 'vera-bridge' ),
			'vera_view_audit_logs',
			'vera-bridge-audit',
			[ $this, 'render_audit_log_page' ]
		);

		add_submenu_page(
			'vera-bridge',
			esc_html__( 'Settings', 'vera-bridge' ),
			esc_html__( 'Settings', 'vera-bridge' ),
			'vera_manage_system',
			'vera-bridge-settings',
			[ $this, 'render_settings_page' ]
		);
	}

	// -------------------------------------------------------------------------
	// Overview page
	// -------------------------------------------------------------------------

	public function render_overview_page() {
		if ( ! VERA_Bridge_Security::current_user_can_vera( 'vera_view_admin_panel' ) ) {
			wp_die( esc_html__( 'Access denied.', 'vera-bridge' ) );
		}

		global $wpdb;
		$mappings_table = VERA_Bridge_DB::get_table_name( 'vera_user_mappings' );
		$audit_table    = VERA_Bridge_DB::get_table_name( 'vera_audit_logs' );

		// phpcs:disable WordPress.DB.PreparedSQL.InterpolatedNotPrepared
		$mappings_count = (int) $wpdb->get_var( "SELECT COUNT(*) FROM `{$mappings_table}`" );
		$audit_count    = (int) $wpdb->get_var( "SELECT COUNT(*) FROM `{$audit_table}`" );
		// phpcs:enable

		$status_counts = VERA_Bridge_Applications::count_by_status();
		$apps_total    = array_sum( $status_counts );

		$mapping_status_counts = VERA_Bridge_Mappings::count_by_status();
		$access_state_counts   = VERA_Bridge_Mappings::count_by_access_state();
		$trial_generation      = $this->is_trial_code_generation_enabled();

		$current_user = wp_get_current_user();
		$user_roles   = $current_user ? implode( ', ', (array) $current_user->roles ) : '—';

		$all_vera_caps = [
			'vera_manage_system', 'vera_manage_users', 'vera_manage_access',
			'vera_view_all_users', 'vera_view_assigned_users', 'vera_view_own_dashboard',
			'vera_view_audit_logs', 'vera_submit_onboarding', 'vera_view_admin_panel',
		];
		$active_caps = array_filter( $all_vera_caps, 'current_user_can' );

		$all_statuses  = VERA_Bridge_Applications::ALLOWED_STATUSES;
		$page_statuses = VERA_Bridge_Pages::get_page_statuses();

		$shortcodes = [
			'[vera_dashboard]'       => 'VERA Panel — kullanıcı pano sayfası',
			'[vera_onboarding_form]' => 'Başvuru Formu — kişiselleştirme formu',
			'[vera_login_box]'       => 'Giriş Kutusu — hesap durumu & yönlendirme',
		];

		$backend_url     = VERA_Bridge_Client::get_backend_url();
		$health_data     = VERA_Bridge_Client::get_instance()->get_bridge_health();
		$backend_ok      = is_array( $health_data ) && ! empty( $health_data['ok'] );
		$backend_version = $backend_ok ? ( $health_data['backend']['version'] ?? '?' ) : '—';
		$pages_ready     = ! empty( $page_statuses ) && ! array_filter(
			$page_statuses,
			static function ( $info ) {
				return 'ok' !== ( $info['status'] ?? '' );
			}
		);
		?>
		<div class="wrap vera-bridge-wrap">
			<h1><?php esc_html_e( 'VERA Bridge — Genel Durum', 'vera-bridge' ); ?></h1>

			<div class="notice notice-info inline">
				<p><strong><?php esc_html_e( 'WEB-1G: Yönetim ve kullanıcı akışı stabilize ediliyor. Trial-code akışı staged durumda; canlı kullanıcı aktivasyonu henüz açılmadı.', 'vera-bridge' ); ?></strong></p>
			</div>

			<h2><?php esc_html_e( 'Altyapı Hazırlığı', 'vera-bridge' ); ?></h2>
			<div class="vera-readiness-grid">
				<?php
				$this->render_readiness_item( 'WordPress bridge aktif', 'ready', 'Plugin aktif ve yönetim menüsü yükleniyor.' );
				$this->render_readiness_item( 'VERA backend health reachable', $backend_ok ? 'ready' : 'warn', $backend_ok ? 'Bridge health doğrulandı.' : 'Bridge health şu anda doğrulanamadı.' );
				$this->render_readiness_item( 'Internal bridge health reachable', $backend_ok ? 'ready' : 'warn', $backend_ok ? ( 'Mod: ' . sanitize_text_field( $health_data['mode'] ?? '—' ) ) : 'İç endpoint kontrolü bekliyor.' );
				$this->render_readiness_item( 'Frontend pages created', $pages_ready ? 'ready' : 'warn', $pages_ready ? 'Panel, başvuru ve giriş sayfaları hazır.' : 'En az bir yönetilen sayfa eksik.' );
				?>
			</div>

			<h2><?php esc_html_e( 'Kullanıcı Akışı Hazırlığı', 'vera-bridge' ); ?></h2>
			<div class="vera-readiness-grid">
				<?php
				$this->render_readiness_item( 'Onboarding form ready', ( ! empty( $page_statuses['onboarding'] ) && 'ok' === $page_statuses['onboarding']['status'] ) ? 'ready' : 'warn', 'Kişiselleştirme formu shortcode ile yayında.' );
				$this->render_readiness_item( 'Application review ready', 'ready', 'Başvuru listesi ve detay inceleme ekranı hazır.' );
				$this->render_readiness_item( 'Mapping workflow ready', 'ready', 'WP kullanıcı eşleştirme ve backend senkron akışı hazır.' );
				$this->render_readiness_item( 'Dashboard summary ready', ( ! empty( $page_statuses['panel'] ) && 'ok' === $page_statuses['panel']['status'] ) ? 'ready' : 'warn', 'Kullanıcı paneli özet seviyesinde sunuluyor.' );
				$this->render_readiness_item( 'Trial code workflow staged', $trial_generation ? 'warn' : 'off', $trial_generation ? 'Staged UI açık; yine de canlı doğrulama tamamlanmadan kullanmayın.' : 'Varsayılan olarak kapalı tutuluyor.' );
				$this->render_readiness_item( 'WhatsApp activation not yet enabled', 'off', 'Canlı WhatsApp aktivasyonu bu adımda açılmadı.' );
				$this->render_readiness_item( 'Payment not yet enabled', 'off', 'Ödeme ve abonelik akışı devre dışı.' );
				?>
			</div>

			<h2><?php esc_html_e( 'Backend Bağlantısı', 'vera-bridge' ); ?></h2>
			<table class="widefat vera-bridge-overview-table">
				<tbody>
					<tr>
						<th><?php esc_html_e( 'Backend URL', 'vera-bridge' ); ?></th>
						<td><code><?php echo esc_html( $backend_url ); ?></code></td>
					</tr>
					<tr>
						<th><?php esc_html_e( 'Status', 'vera-bridge' ); ?></th>
						<td>
							<?php if ( $backend_ok ) : ?>
								<span class="vera-badge vera-badge--code_ready"><?php esc_html_e( 'Erişilebilir', 'vera-bridge' ); ?></span>
								<span class="vera-badge vera-badge--submitted"><?php echo esc_html( 'v' . $backend_version ); ?></span>
							<?php else : ?>
								<span class="vera-badge vera-badge--rejected"><?php esc_html_e( 'Doğrulanamadı', 'vera-bridge' ); ?></span>
								<em><?php esc_html_e( 'Canlı doğrulama ayrıca yapılmalıdır; bu adımda restart uygulanmaz.', 'vera-bridge' ); ?></em>
							<?php endif; ?>
						</td>
					</tr>
					<?php if ( $backend_ok ) : ?>
					<tr>
						<th><?php esc_html_e( 'Bridge Mode', 'vera-bridge' ); ?></th>
						<td><?php echo esc_html( $health_data['mode'] ?? '—' ); ?></td>
					</tr>
					<?php endif; ?>
				</tbody>
			</table>

			<h2><?php esc_html_e( 'Plugin Info', 'vera-bridge' ); ?></h2>
			<table class="widefat vera-bridge-overview-table">
				<tbody>
					<tr>
						<th><?php esc_html_e( 'Plugin Version', 'vera-bridge' ); ?></th>
						<td><?php echo esc_html( VERA_BRIDGE_VERSION ); ?></td>
					</tr>
					<tr>
						<th><?php esc_html_e( 'Your Roles', 'vera-bridge' ); ?></th>
						<td><?php echo esc_html( $user_roles ?: '—' ); ?></td>
					</tr>
					<tr>
						<th><?php esc_html_e( 'Your VERA Capabilities', 'vera-bridge' ); ?></th>
						<td><?php echo esc_html( implode( ', ', $active_caps ) ?: '—' ); ?></td>
					</tr>
				</tbody>
			</table>

			<h2><?php esc_html_e( 'Mapping Counts', 'vera-bridge' ); ?></h2>
			<table class="widefat">
				<thead>
					<tr>
						<th><?php esc_html_e( 'Mapping Durumu', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Count', 'vera-bridge' ); ?></th>
					</tr>
				</thead>
				<tbody>
					<?php foreach ( $mapping_status_counts as $st => $cnt ) : ?>
					<tr>
						<td><span class="vera-badge vera-badge--<?php echo esc_attr( $st ); ?>"><?php echo esc_html( VERA_Bridge_Statuses::mapping_label( $st ) ); ?></span></td>
						<td><?php echo (int) $cnt; ?></td>
					</tr>
					<?php endforeach; ?>
				</tbody>
			</table>

			<h2><?php esc_html_e( 'Access State Counts', 'vera-bridge' ); ?></h2>
			<table class="widefat">
				<thead>
					<tr>
						<th><?php esc_html_e( 'Erişim Durumu', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Count', 'vera-bridge' ); ?></th>
					</tr>
				</thead>
				<tbody>
					<?php foreach ( $access_state_counts as $st => $cnt ) : ?>
					<tr>
						<td><span class="vera-badge vera-badge--<?php echo esc_attr( $st ); ?>"><?php echo esc_html( VERA_Bridge_Statuses::access_label( $st ) ); ?></span></td>
						<td><?php echo (int) $cnt; ?></td>
					</tr>
					<?php endforeach; ?>
				</tbody>
			</table>

			<h2><?php esc_html_e( 'Frontend Pages', 'vera-bridge' ); ?></h2>
			<table class="widefat">
				<thead>
					<tr>
						<th><?php esc_html_e( 'Page', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Status', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'URL', 'vera-bridge' ); ?></th>
					</tr>
				</thead>
				<tbody>
					<?php foreach ( $page_statuses as $key => $info ) :
						$badge_class = 'ok' === $info['status'] ? 'code_ready' : ( 'missing' === $info['status'] ? 'rejected' : 'in_review' );
					?>
					<tr>
						<td><strong><?php echo esc_html( $info['title'] ); ?></strong><br><code>/<?php echo esc_html( $info['slug'] ); ?>/</code></td>
						<td><span class="vera-badge vera-badge--<?php echo esc_attr( $badge_class ); ?>"><?php echo esc_html( $info['status'] ); ?></span></td>
						<td>
							<?php if ( $info['url'] ) : ?>
								<a href="<?php echo esc_url( $info['url'] ); ?>" target="_blank"><?php echo esc_html( $info['url'] ); ?></a>
							<?php else : ?>
								<em><?php esc_html_e( 'Not yet created', 'vera-bridge' ); ?></em>
							<?php endif; ?>
						</td>
					</tr>
					<?php endforeach; ?>
				</tbody>
			</table>

			<h2><?php esc_html_e( 'Shortcodes', 'vera-bridge' ); ?></h2>
			<table class="widefat">
				<tbody>
					<?php foreach ( $shortcodes as $sc => $desc ) : ?>
					<tr>
						<td><code><?php echo esc_html( $sc ); ?></code></td>
						<td><?php echo esc_html( $desc ); ?></td>
					</tr>
					<?php endforeach; ?>
				</tbody>
			</table>

			<h2><?php esc_html_e( 'Quick Links', 'vera-bridge' ); ?></h2>
			<div class="vera-admin-actions">
				<a class="button button-primary" href="<?php echo esc_url( menu_page_url( 'vera-bridge-applications', false ) ); ?>"><?php esc_html_e( 'Applications', 'vera-bridge' ); ?></a>
				<a class="button" href="<?php echo esc_url( menu_page_url( 'vera-bridge-mappings', false ) ); ?>"><?php esc_html_e( 'User Mappings', 'vera-bridge' ); ?></a>
				<a class="button" href="<?php echo esc_url( menu_page_url( 'vera-bridge-pages', false ) ); ?>"><?php esc_html_e( 'Pages', 'vera-bridge' ); ?></a>
				<a class="button" href="<?php echo esc_url( menu_page_url( 'vera-bridge-settings', false ) ); ?>"><?php esc_html_e( 'Settings', 'vera-bridge' ); ?></a>
			</div>

			<h2><?php esc_html_e( 'Table Row Counts', 'vera-bridge' ); ?></h2>
			<table class="widefat">
				<thead>
					<tr>
						<th><?php esc_html_e( 'Table / Status', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Rows', 'vera-bridge' ); ?></th>
					</tr>
				</thead>
				<tbody>
					<tr>
						<td><?php esc_html_e( 'User Mappings', 'vera-bridge' ); ?></td>
						<td><?php echo esc_html( $mappings_count ); ?></td>
					</tr>
					<tr>
						<td><strong><?php esc_html_e( 'Applications (total)', 'vera-bridge' ); ?></strong></td>
						<td><strong><?php echo esc_html( $apps_total ); ?></strong></td>
					</tr>
					<?php foreach ( $all_statuses as $st ) : ?>
					<tr>
						<td>&nbsp;&nbsp;&#8627; <span class="vera-badge vera-badge--<?php echo esc_attr( $st ); ?>"><?php echo esc_html( VERA_Bridge_Statuses::application_label( $st ) ); ?></span></td>
						<td><?php echo esc_html( $status_counts[ $st ] ?? 0 ); ?></td>
					</tr>
					<?php endforeach; ?>
					<tr>
						<td><?php esc_html_e( 'Audit Logs', 'vera-bridge' ); ?></td>
						<td><?php echo esc_html( $audit_count ); ?></td>
					</tr>
				</tbody>
			</table>
		</div>
		<?php
	}

	// -------------------------------------------------------------------------
	// Pages page
	// -------------------------------------------------------------------------

	public function render_pages_page() {
		if ( ! VERA_Bridge_Security::current_user_can_vera( 'vera_view_admin_panel' ) ) {
			wp_die( esc_html__( 'Access denied.', 'vera-bridge' ) );
		}

		$page_statuses = VERA_Bridge_Pages::get_page_statuses();
		$shortcodes    = [
			'panel'      => '[vera_dashboard]',
			'onboarding' => '[vera_onboarding_form]',
			'login'      => '[vera_login_box]',
		];
		?>
		<div class="wrap vera-bridge-wrap">
			<h1><?php esc_html_e( 'VERA Bridge — Pages', 'vera-bridge' ); ?></h1>
			<p class="description"><?php esc_html_e( 'Read-only view. Pages are managed automatically.', 'vera-bridge' ); ?></p>

			<table class="widefat striped">
				<thead>
					<tr>
						<th><?php esc_html_e( 'Key', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Title', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Slug', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Status', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Managed', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Shortcode', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'URL', 'vera-bridge' ); ?></th>
					</tr>
				</thead>
				<tbody>
					<?php foreach ( $page_statuses as $key => $info ) :
						$badge_class = 'ok' === $info['status'] ? 'code_ready' : ( 'missing' === $info['status'] ? 'rejected' : 'in_review' );
					?>
					<tr>
						<td><code><?php echo esc_html( $key ); ?></code></td>
						<td><?php echo esc_html( $info['title'] ); ?></td>
						<td><code><?php echo esc_html( $info['slug'] ); ?></code></td>
						<td>
							<span class="vera-badge vera-badge--<?php echo esc_attr( $badge_class ); ?>">
								<?php echo esc_html( $info['status'] ); ?>
							</span>
						</td>
						<td><?php echo $info['managed'] ? '&#10003;' : '—'; ?></td>
						<td><code><?php echo esc_html( $shortcodes[ $key ] ?? '—' ); ?></code></td>
						<td>
							<?php if ( $info['url'] ) : ?>
								<a href="<?php echo esc_url( $info['url'] ); ?>" target="_blank">
									<?php echo esc_html( $info['url'] ); ?>
								</a>
							<?php else : ?>
								<em><?php esc_html_e( '—', 'vera-bridge' ); ?></em>
							<?php endif; ?>
						</td>
					</tr>
					<?php endforeach; ?>
				</tbody>
			</table>
		</div>
		<?php
	}

	// -------------------------------------------------------------------------
	// User Mappings page
	// -------------------------------------------------------------------------

	public function render_mappings_page() {
		if ( ! VERA_Bridge_Security::current_user_can_vera( 'vera_manage_users' ) ) {
			wp_die( esc_html__( 'Access denied.', 'vera-bridge' ) );
		}

		$trial_code_state = $this->maybe_handle_trial_code_request( 'mappings' );
		$rows             = VERA_Bridge_Mappings::get_all( 50 );
		$flash            = isset( $_GET['vera_notice'] ) ? sanitize_text_field( wp_unslash( $_GET['vera_notice'] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification.Recommended
		$flash_type       = isset( $_GET['vera_notice_type'] ) ? sanitize_key( $_GET['vera_notice_type'] ) : 'success'; // phpcs:ignore WordPress.Security.NonceVerification.Recommended
		$backend_health   = VERA_Bridge_Client::get_instance()->get_bridge_health();
		$backend_ok       = is_array( $backend_health ) && ! empty( $backend_health['ok'] );
		$can_manage_access = VERA_Bridge_Security::current_user_can_vera( 'vera_manage_access' );
		$trial_generation = $this->is_trial_code_generation_enabled();
		?>
		<div class="wrap vera-bridge-wrap">
			<h1><?php esc_html_e( 'VERA Bridge — Kullanıcı Eşleştirmeleri', 'vera-bridge' ); ?></h1>

			<?php $this->render_trial_code_notice( $trial_code_state ); ?>

			<?php if ( $flash ) : ?>
				<div class="notice notice-<?php echo 'error' === $flash_type ? 'error' : 'success'; ?> is-dismissible"><p><?php echo esc_html( $flash ); ?></p></div>
			<?php endif; ?>

			<h2><?php esc_html_e( 'Mapping Oluştur / Güncelle', 'vera-bridge' ); ?></h2>
			<p class="description"><?php esc_html_e( 'Yalnızca yöneticiler içindir. VERA user ID kayıt öncesi internal backend üzerinden doğrulanır; backend geçici olarak kapalıysa tek güvenli fallback pending_backend_validation durumudur.', 'vera-bridge' ); ?></p>
			<div class="vera-inline-warning">
				<p><?php esc_html_e( 'Trial code uçları staged olabilir; canlı kullanım için ayrıca restart/live verification gerekir.', 'vera-bridge' ); ?></p>
			</div>
			<div class="vera-inline-muted">
				<p><?php esc_html_e( 'Bu ekranda raw kod veya provider ID gösterilmez.', 'vera-bridge' ); ?></p>
			</div>

			<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
				<?php wp_nonce_field( 'vera_save_mapping', 'vera_mapping_nonce' ); ?>
				<input type="hidden" name="action" value="vera_save_mapping">

				<table class="form-table">
					<tr>
						<th><label for="vera_wp_user_email"><?php esc_html_e( 'WordPress Kullanıcısı (email veya kullanıcı adı)', 'vera-bridge' ); ?></label></th>
						<td>
							<input type="text" id="vera_wp_user_email" name="wp_user_lookup" class="regular-text" placeholder="email@example.com" required>
							<p class="description"><?php esc_html_e( 'WP kullanıcı email adresi veya kullanıcı adını girin. Sistem bunu otomatik olarak WP user ID değerine çözer.', 'vera-bridge' ); ?></p>
						</td>
					</tr>
					<tr>
						<th><label for="vera_vera_user_id"><?php esc_html_e( 'VERA User ID', 'vera-bridge' ); ?></label></th>
						<td>
							<input type="text" id="vera_vera_user_id" name="vera_user_id" class="regular-text" placeholder="e.g. default" maxlength="40" required
								pattern="[A-Za-z0-9_-]{1,40}">
							<p class="description"><?php esc_html_e( 'Yalnızca harf, rakam, alt çizgi ve tire kullanın. En fazla 40 karakter; backend kaydıyla eşleşmelidir.', 'vera-bridge' ); ?></p>
						</td>
					</tr>
					<tr>
						<th><label for="vera_mapping_status"><?php esc_html_e( 'Mapping Durumu', 'vera-bridge' ); ?></label></th>
						<td>
							<select id="vera_mapping_status" name="mapping_status">
								<?php foreach ( VERA_Bridge_Mappings::ALLOWED_MAPPING_STATUSES as $st ) : ?>
									<option value="<?php echo esc_attr( $st ); ?>"><?php echo esc_html( VERA_Bridge_Statuses::mapping_label( $st ) ); ?></option>
								<?php endforeach; ?>
							</select>
							<p class="description"><?php esc_html_e( 'Erişim ve WhatsApp bağlantı alanları backend’den gelen güvenli alanlarla senkronize edilir.', 'vera-bridge' ); ?></p>
						</td>
					</tr>
					<tr>
						<th><?php esc_html_e( 'Fallback', 'vera-bridge' ); ?></th>
						<td><label><input type="checkbox" name="allow_pending_unreachable" value="1"> <?php esc_html_e( 'Backend erişilemezse yalnızca pending_backend_validation olarak kaydetmeye izin ver.', 'vera-bridge' ); ?></label></td>
					</tr>
				</table>

				<p class="submit">
					<button type="submit" class="button button-primary"><?php esc_html_e( 'Doğrula ve Kaydet', 'vera-bridge' ); ?></button>
				</p>
			</form>

			<h2><?php esc_html_e( 'Mevcut Eşleştirmeler', 'vera-bridge' ); ?></h2>
			<table class="widefat striped">
				<thead>
					<tr>
						<th>ID</th>
						<th><?php esc_html_e( 'WP User ID', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'WP User Email', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'VERA User ID', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Mapping Durumu', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Erişim Durumu', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'WhatsApp', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Senkron Durumu', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Bağlı Sağlayıcı (maskeli)', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Trial Kod Durumu (maskeli)', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Updated', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Action', 'vera-bridge' ); ?></th>
					</tr>
				</thead>
				<tbody>
					<?php if ( empty( $rows ) ) : ?>
						<tr><td colspan="12"><?php esc_html_e( 'Henüz eşleştirme yok.', 'vera-bridge' ); ?></td></tr>
					<?php else : ?>
						<?php foreach ( $rows as $row ) : ?>
							<?php $wp_user = get_userdata( (int) $row['wp_user_id'] ); ?>
							<?php
							$trial_codes = null;
							if ( $backend_ok ) {
								$trial_codes = VERA_Bridge_Client::get_instance()->list_trial_codes( $row['vera_user_id'] );
							}
							?>
							<tr>
								<td><?php echo VERA_Bridge_Security::esc_table_cell( $row['id'] ); ?></td>
								<td><?php echo VERA_Bridge_Security::esc_table_cell( $row['wp_user_id'] ); ?></td>
								<td><?php echo VERA_Bridge_Security::esc_table_cell( $wp_user ? $wp_user->user_email : $row['email'] ); ?></td>
								<td><?php echo VERA_Bridge_Security::esc_table_cell( $row['vera_user_id'] ); ?></td>
								<td><span class="vera-badge vera-badge--<?php echo esc_attr( sanitize_key( $row['mapping_status'] ) ); ?>"><?php echo esc_html( VERA_Bridge_Statuses::mapping_label( $row['mapping_status'] ) ); ?></span></td>
								<td><span class="vera-badge vera-badge--<?php echo esc_attr( sanitize_key( $row['access_state'] ) ); ?>"><?php echo esc_html( VERA_Bridge_Statuses::access_label( $row['access_state'] ) ); ?></span></td>
								<td><span class="vera-badge vera-badge--<?php echo esc_attr( sanitize_key( $row['whatsapp_link_state'] ) ); ?>"><?php echo esc_html( VERA_Bridge_Statuses::whatsapp_label( $row['whatsapp_link_state'] ) ); ?></span></td>
								<td><?php $this->render_sync_status_badge( $row, $backend_ok ); ?></td>
								<td><?php echo VERA_Bridge_Security::esc_table_cell( $row['linked_provider_masked'] ?: '—' ); ?></td>
								<td><?php $this->render_trial_code_summary_cell( $trial_codes, $backend_ok ); ?></td>
								<td><?php echo VERA_Bridge_Security::esc_table_cell( $row['updated_at'] ); ?></td>
								<td>
									<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
										<?php wp_nonce_field( 'vera_sync_mapping_' . (int) $row['wp_user_id'], 'vera_sync_nonce' ); ?>
										<input type="hidden" name="action" value="vera_sync_mapping">
										<input type="hidden" name="wp_user_id" value="<?php echo esc_attr( (int) $row['wp_user_id'] ); ?>">
										<button type="submit" class="button button-small"><?php esc_html_e( 'Backend’den Senkronize Et', 'vera-bridge' ); ?></button>
									</form>
									<?php if ( $can_manage_access ) : ?>
										<?php $this->render_trial_code_action_form( 'mapping', (int) $row['wp_user_id'], 0, $trial_generation, $backend_ok ); ?>
									<?php endif; ?>
								</td>
							</tr>
						<?php endforeach; ?>
					<?php endif; ?>
				</tbody>
			</table>
		</div>
		<?php
	}

	// -------------------------------------------------------------------------
	// Admin POST: save mapping
	// -------------------------------------------------------------------------

	public function handle_save_mapping() {
		if ( ! VERA_Bridge_Security::current_user_can_vera( 'vera_manage_users' ) ) {
			wp_die( esc_html__( 'Access denied.', 'vera-bridge' ) );
		}

		if ( ! isset( $_POST['vera_mapping_nonce'] ) ||
			! wp_verify_nonce( sanitize_text_field( wp_unslash( $_POST['vera_mapping_nonce'] ) ), 'vera_save_mapping' )
		) {
			wp_die( esc_html__( 'Security check failed.', 'vera-bridge' ) );
		}

		$app_id                 = absint( $_POST['app_id'] ?? 0 );
		$wp_user_lookup         = sanitize_text_field( wp_unslash( $_POST['wp_user_lookup'] ?? '' ) );
		$posted_wp_user_id      = absint( $_POST['wp_user_id'] ?? 0 );
		$vera_user_id           = sanitize_text_field( wp_unslash( $_POST['vera_user_id'] ?? '' ) );
		$mapping_status         = sanitize_key( $_POST['mapping_status'] ?? 'pending_backend_validation' );
		$allow_pending_fallback = ! empty( $_POST['allow_pending_unreachable'] );
		$confirm_user_id_change = ! empty( $_POST['confirm_vera_user_id_change'] );

		$redirect_base = $this->get_mapping_redirect_url( $app_id );

		if ( empty( $vera_user_id ) ) {
			$this->redirect_with_notice( $redirect_base, 'VERA user ID is required.', 'error' );
		}
		if ( ! in_array( $mapping_status, VERA_Bridge_Mappings::ALLOWED_MAPPING_STATUSES, true ) ) {
			$this->redirect_with_notice( $redirect_base, 'Invalid mapping status.', 'error' );
		}

		if ( $app_id ) {
			$app = VERA_Bridge_Applications::get_by_id( $app_id );
			if ( ! $app ) {
				$this->redirect_with_notice( $redirect_base, 'Application not found.', 'error' );
			}
			$posted_wp_user_id = absint( $app['wp_user_id'] ?? 0 );
		}

		$wp_user_id = $posted_wp_user_id;
		if ( ! $wp_user_id && $wp_user_lookup ) {
			$wp_user = get_user_by( 'email', $wp_user_lookup );
			if ( ! $wp_user ) {
				$wp_user = get_user_by( 'login', $wp_user_lookup );
			}
			$wp_user_id = $wp_user ? (int) $wp_user->ID : 0;
		}

		if ( ! $wp_user_id ) {
			$this->redirect_with_notice( $redirect_base, 'Valid WordPress user is required.', 'error' );
		}

		$wp_user = get_userdata( $wp_user_id );
		if ( ! $wp_user ) {
			$this->redirect_with_notice( $redirect_base, 'WordPress user not found.', 'error' );
		}

		if ( ! VERA_Bridge_Client::is_valid_vera_user_id( $vera_user_id ) ) {
			VERA_Bridge_Audit::log( 'application_mapping_validation_failed', 'mapping', $vera_user_id, [
				'wp_user_id'     => $wp_user_id,
				'application_id' => $app_id ?: null,
				'reason'         => 'invalid_vera_user_id_format',
			] );
			$this->redirect_with_notice( $redirect_base, 'Invalid VERA user ID format.', 'error' );
		}

		$existing_mapping = VERA_Bridge_Mappings::get_mapping_by_wp_user_id( $wp_user_id );
		if ( $existing_mapping && $existing_mapping['vera_user_id'] !== $vera_user_id && ! $confirm_user_id_change ) {
			$this->redirect_with_notice( $redirect_base, 'Changing an existing VERA user ID requires confirmation.', 'error' );
		}

		$backend_status = VERA_Bridge_Client::get_instance()->get_user_status( $vera_user_id );
		$backend_ok     = is_array( $backend_status ) && ! empty( $backend_status['ok'] );
		$backend_exists = $backend_ok && ! empty( $backend_status['exists'] );

		if ( ! $backend_ok ) {
			VERA_Bridge_Audit::log( 'application_mapping_validation_failed', 'mapping', $vera_user_id, [
				'wp_user_id'        => $wp_user_id,
				'application_id'    => $app_id ?: null,
				'requested_status'  => $mapping_status,
				'reason'            => 'backend_unreachable',
			] );

			if ( ! $allow_pending_fallback || 'pending_backend_validation' !== $mapping_status ) {
				$this->redirect_with_notice( $redirect_base, 'Backend unreachable. Only pending_backend_validation can be saved when explicit fallback is checked.', 'error' );
			}

			$result = VERA_Bridge_Mappings::upsert_mapping( $wp_user_id, $vera_user_id, [
				'mapping_status'      => 'pending_backend_validation',
				'access_state'        => 'unknown',
				'whatsapp_link_state' => 'unlinked',
			] );

			if ( is_wp_error( $result ) ) {
				$this->redirect_with_notice( $redirect_base, VERA_Bridge_Client::sanitize_error_message( $result ), 'error' );
			}

			VERA_Bridge_Audit::log(
				$existing_mapping ? 'application_mapping_updated' : 'application_mapping_created',
				'mapping',
				$vera_user_id,
				[
					'wp_user_id'     => $wp_user_id,
					'application_id' => $app_id ?: null,
					'mapping_status' => 'pending_backend_validation',
					'backend_ok'     => false,
				]
			);

			$this->redirect_with_notice( $redirect_base, 'Mapping saved as pending_backend_validation because backend was unreachable.', 'success' );
		}

		if ( ! $backend_exists ) {
			VERA_Bridge_Audit::log( 'application_mapping_validation_failed', 'mapping', $vera_user_id, [
				'wp_user_id'     => $wp_user_id,
				'application_id' => $app_id ?: null,
				'reason'         => 'backend_user_not_found',
			] );
			$this->redirect_with_notice( $redirect_base, 'VERA user ID was rejected by backend validation.', 'error' );
		}

		$result = VERA_Bridge_Mappings::upsert_mapping(
			$wp_user_id,
			$vera_user_id,
			array_merge(
				[ 'mapping_status' => $mapping_status ],
				VERA_Bridge_Mappings::extract_backend_sync_fields( $backend_status )
			)
		);

		if ( is_wp_error( $result ) ) {
			$this->redirect_with_notice( $redirect_base, VERA_Bridge_Client::sanitize_error_message( $result ), 'error' );
		}

		VERA_Bridge_Audit::log(
			$existing_mapping ? 'application_mapping_updated' : 'application_mapping_created',
			'mapping',
			$vera_user_id,
			[
				'wp_user_id'     => $wp_user_id,
				'application_id' => $app_id ?: null,
				'mapping_status' => $mapping_status,
				'backend_ok'     => true,
			]
		);

		$this->redirect_with_notice( $redirect_base, 'Mapping validated and saved.', 'success' );
	}

	public function handle_sync_mapping() {
		if ( ! VERA_Bridge_Security::current_user_can_vera( 'vera_manage_users' ) ) {
			wp_die( esc_html__( 'Access denied.', 'vera-bridge' ) );
		}

		$wp_user_id = absint( $_POST['wp_user_id'] ?? 0 );
		if ( ! $wp_user_id ) {
			wp_die( esc_html__( 'Invalid WordPress user ID.', 'vera-bridge' ) );
		}

		if ( ! isset( $_POST['vera_sync_nonce'] ) ||
			! wp_verify_nonce( sanitize_text_field( wp_unslash( $_POST['vera_sync_nonce'] ) ), 'vera_sync_mapping_' . $wp_user_id )
		) {
			wp_die( esc_html__( 'Security check failed.', 'vera-bridge' ) );
		}

		$mapping  = VERA_Bridge_Mappings::get_mapping_by_wp_user_id( $wp_user_id );
		$redirect = $this->get_mapping_redirect_url( absint( $_POST['app_id'] ?? 0 ) );

		if ( ! $mapping ) {
			$this->redirect_with_notice( $redirect, 'Mapping not found.', 'error' );
		}

		$backend_status = VERA_Bridge_Client::get_instance()->get_user_status( $mapping['vera_user_id'] );
		$backend_ok     = is_array( $backend_status ) && ! empty( $backend_status['ok'] ) && ! empty( $backend_status['exists'] );

		if ( ! $backend_ok ) {
			VERA_Bridge_Audit::log( 'application_mapping_validation_failed', 'mapping', $mapping['vera_user_id'], [
				'wp_user_id'     => $wp_user_id,
				'application_id' => absint( $_POST['app_id'] ?? 0 ) ?: null,
				'reason'         => 'sync_backend_unavailable_or_missing',
			] );
			$this->redirect_with_notice( $redirect, 'Backend sync failed. Mapping was not changed.', 'error' );
		}

		$result = VERA_Bridge_Mappings::sync_from_backend( $mapping, $backend_status );
		if ( is_wp_error( $result ) || false === $result ) {
			$this->redirect_with_notice( $redirect, is_wp_error( $result ) ? VERA_Bridge_Client::sanitize_error_message( $result ) : 'Sync failed.', 'error' );
		}

		VERA_Bridge_Audit::log( 'mapping_synced_from_backend', 'mapping', $mapping['vera_user_id'], [
			'wp_user_id'     => $wp_user_id,
			'application_id' => absint( $_POST['app_id'] ?? 0 ) ?: null,
		] );

		$this->redirect_with_notice( $redirect, 'Mapping synchronized from backend.', 'success' );
	}

	// -------------------------------------------------------------------------
	// Applications page (list + detail view)
	// -------------------------------------------------------------------------

	public function render_applications_page() {
		if ( ! VERA_Bridge_Security::current_user_can_vera( 'vera_manage_users' ) ) {
			wp_die( esc_html__( 'Access denied.', 'vera-bridge' ) );
		}

		// phpcs:ignore WordPress.Security.NonceVerification.Recommended
		$app_id = isset( $_GET['app_id'] ) ? absint( $_GET['app_id'] ) : 0;

		if ( $app_id ) {
			$this->render_application_detail( $app_id );
		} else {
			$this->render_applications_list();
		}
	}

	private function render_applications_list() {
		$rows = VERA_Bridge_Applications::get_all( 100 );

		// phpcs:ignore WordPress.Security.NonceVerification.Recommended
		$updated = isset( $_GET['vera_updated'] ) && '1' === $_GET['vera_updated'];
		?>
		<div class="wrap vera-bridge-wrap">
			<h1><?php esc_html_e( 'VERA Bridge — Başvurular', 'vera-bridge' ); ?></h1>

			<?php if ( $updated ) : ?>
				<div class="notice notice-success is-dismissible"><p><?php esc_html_e( 'Başvuru güncellendi.', 'vera-bridge' ); ?></p></div>
			<?php endif; ?>

			<table class="widefat striped vera-apps-table">
				<thead>
					<tr>
						<th>ID</th>
						<th><?php esc_html_e( 'WP User', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Email', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Full Name', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Goal', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Status', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Sonraki Adım', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Created', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Updated', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Action', 'vera-bridge' ); ?></th>
					</tr>
				</thead>
				<tbody>
					<?php if ( empty( $rows ) ) : ?>
						<tr><td colspan="10"><?php esc_html_e( 'Henüz başvuru yok.', 'vera-bridge' ); ?></td></tr>
					<?php else : ?>
						<?php foreach ( $rows as $row ) : ?>
							<?php
							$payload    = VERA_Bridge_Applications::decode_payload( $row['payload_json'] );
							$full_name  = $payload['full_name'] ?? '—';
							$goal       = $this->goal_label( $payload['goal_type'] ?? '' );
							$status     = sanitize_key( $row['application_status'] );
							$detail_url = add_query_arg( 'app_id', absint( $row['id'] ), menu_page_url( 'vera-bridge-applications', false ) );
							?>
							<tr>
								<td><?php echo VERA_Bridge_Security::esc_table_cell( $row['id'] ); ?></td>
								<td><?php echo VERA_Bridge_Security::esc_table_cell( $row['wp_user_id'] ?? '—' ); ?></td>
								<td><?php echo VERA_Bridge_Security::esc_table_cell( $row['email'] ); ?></td>
								<td><?php echo VERA_Bridge_Security::esc_table_cell( $full_name ); ?></td>
								<td><?php echo VERA_Bridge_Security::esc_table_cell( $goal ); ?></td>
								<td><span class="vera-badge vera-badge--<?php echo esc_attr( $status ); ?>"><?php echo esc_html( VERA_Bridge_Statuses::application_label( $status ) ); ?></span></td>
								<td><?php echo esc_html( VERA_Bridge_Statuses::application_next_step( $status ) ); ?></td>
								<td><?php echo VERA_Bridge_Security::esc_table_cell( $row['created_at'] ); ?></td>
								<td><?php echo VERA_Bridge_Security::esc_table_cell( $row['updated_at'] ); ?></td>
								<td><a href="<?php echo esc_url( $detail_url ); ?>"><?php esc_html_e( 'View', 'vera-bridge' ); ?></a></td>
							</tr>
						<?php endforeach; ?>
					<?php endif; ?>
				</tbody>
			</table>
		</div>
		<?php
	}

	private function render_application_detail( $app_id ) {
		$trial_code_state = $this->maybe_handle_trial_code_request( 'application', $app_id );
		$app = VERA_Bridge_Applications::get_by_id( $app_id );
		if ( ! $app ) {
			echo '<div class="wrap"><p>' . esc_html__( 'Application not found.', 'vera-bridge' ) . '</p></div>';
			return;
		}

		$payload         = VERA_Bridge_Applications::decode_payload( $app['payload_json'] );
		$status          = sanitize_key( $app['application_status'] );
		$list_url        = menu_page_url( 'vera-bridge-applications', false );
		$wp_user_id      = absint( $app['wp_user_id'] ?? 0 );
		$mapping         = $wp_user_id ? VERA_Bridge_Mappings::get_mapping_by_wp_user_id( $wp_user_id ) : null;
		$mapping_backend = $mapping ? VERA_Bridge_Client::get_instance()->get_user_status( $mapping['vera_user_id'] ) : null;
		$backend_health  = VERA_Bridge_Client::get_instance()->get_bridge_health();
		$backend_ok      = is_array( $backend_health ) && ! empty( $backend_health['ok'] );
		$trial_codes     = $mapping && $backend_ok ? VERA_Bridge_Client::get_instance()->list_trial_codes( $mapping['vera_user_id'] ) : null;
		$can_manage_access = VERA_Bridge_Security::current_user_can_vera( 'vera_manage_access' );
		$trial_generation  = $this->is_trial_code_generation_enabled();

		$just_updated = isset( $_GET['vera_updated'] ) && '1' === $_GET['vera_updated']; // phpcs:ignore WordPress.Security.NonceVerification.Recommended
		$flash        = isset( $_GET['vera_notice'] ) ? sanitize_text_field( wp_unslash( $_GET['vera_notice'] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification.Recommended
		$flash_type   = isset( $_GET['vera_notice_type'] ) ? sanitize_key( $_GET['vera_notice_type'] ) : 'success'; // phpcs:ignore WordPress.Security.NonceVerification.Recommended
		?>
		<div class="wrap vera-bridge-wrap">
			<h1>
				<?php esc_html_e( 'Başvuru Detayı', 'vera-bridge' ); ?>
				<a href="<?php echo esc_url( $list_url ); ?>" class="page-title-action"><?php esc_html_e( '← Listeye Dön', 'vera-bridge' ); ?></a>
			</h1>

			<?php if ( $just_updated ) : ?>
				<div class="notice notice-success is-dismissible"><p><?php esc_html_e( 'Başvuru başarıyla güncellendi.', 'vera-bridge' ); ?></p></div>
			<?php endif; ?>
			<?php $this->render_trial_code_notice( $trial_code_state ); ?>
			<?php if ( $flash ) : ?>
				<div class="notice notice-<?php echo 'error' === $flash_type ? 'error' : 'success'; ?> is-dismissible"><p><?php echo esc_html( $flash ); ?></p></div>
			<?php endif; ?>

			<div class="vera-detail-grid">
				<div class="vera-detail-card">
					<h2><?php esc_html_e( 'Application Info', 'vera-bridge' ); ?></h2>
					<table class="widefat">
						<tbody>
							<tr><th><?php esc_html_e( 'ID', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $app['id'] ); ?></td></tr>
							<tr><th><?php esc_html_e( 'WP User ID', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $app['wp_user_id'] ?? '—' ); ?></td></tr>
							<tr><th><?php esc_html_e( 'Email', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $app['email'] ); ?></td></tr>
							<tr>
								<th><?php esc_html_e( 'Status', 'vera-bridge' ); ?></th>
								<td>
									<span class="vera-badge vera-badge--<?php echo esc_attr( $status ); ?>"><?php echo esc_html( VERA_Bridge_Statuses::application_label( $status ) ); ?></span>
									<div class="vera-admin-meta-note"><?php echo esc_html( VERA_Bridge_Statuses::application_next_step( $status ) ); ?></div>
								</td>
							</tr>
							<tr><th><?php esc_html_e( 'Created', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $app['created_at'] ); ?></td></tr>
							<tr><th><?php esc_html_e( 'Updated', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $app['updated_at'] ); ?></td></tr>
						</tbody>
					</table>
				</div>

				<div class="vera-detail-card">
					<h2><?php esc_html_e( 'Profile Data', 'vera-bridge' ); ?></h2>
					<table class="widefat">
						<tbody>
							<tr><th><?php esc_html_e( 'Full Name', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $payload['full_name'] ?? '—' ); ?></td></tr>
							<tr><th><?php esc_html_e( 'Age', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $payload['age'] ?? '—' ); ?></td></tr>
							<tr><th><?php esc_html_e( 'Height (cm)', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $payload['height_cm'] ?? '—' ); ?></td></tr>
							<tr><th><?php esc_html_e( 'Current Weight (kg)', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $payload['current_weight_kg'] ?? '—' ); ?></td></tr>
							<tr><th><?php esc_html_e( 'Target Weight (kg)', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $payload['target_weight_kg'] ?? '—' ); ?></td></tr>
							<tr><th><?php esc_html_e( 'Goal', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $this->goal_label( $payload['goal_type'] ?? '' ) ); ?></td></tr>
							<tr><th><?php esc_html_e( 'Activity Level', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $this->activity_label( $payload['activity_level'] ?? '' ) ); ?></td></tr>
						</tbody>
					</table>
				</div>

				<div class="vera-detail-card">
					<h2><?php esc_html_e( 'Lifestyle Details', 'vera-bridge' ); ?></h2>
					<table class="widefat">
						<tbody>
							<tr><th><?php esc_html_e( 'Diet Preferences', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $payload['diet_preferences'] ?? '—' ); ?></td></tr>
							<tr><th><?php esc_html_e( 'Allergies / Restrictions', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $payload['allergies_or_restrictions'] ?? '—' ); ?></td></tr>
							<tr><th><?php esc_html_e( 'Typical Meal Pattern', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $payload['typical_meal_pattern'] ?? '—' ); ?></td></tr>
							<tr><th><?php esc_html_e( 'Sleep Routine', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $payload['sleep_routine'] ?? '—' ); ?></td></tr>
							<tr><th><?php esc_html_e( 'Notes', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $payload['notes'] ?? '—' ); ?></td></tr>
						</tbody>
					</table>
				</div>

				<?php if ( ! empty( $app['admin_notes'] ) ) : ?>
				<div class="vera-detail-card vera-detail-card--full">
					<h2><?php esc_html_e( 'Admin Notes', 'vera-bridge' ); ?></h2>
					<p><?php echo nl2br( esc_html( $app['admin_notes'] ) ); ?></p>
				</div>
				<?php endif; ?>

				<div class="vera-detail-card">
					<h2><?php esc_html_e( 'Operational Checklist', 'vera-bridge' ); ?></h2>
					<div class="vera-checklist">
						<?php $this->render_operational_checklist( $app, $mapping, $mapping_backend, $backend_ok ); ?>
					</div>
				</div>

				<div class="vera-detail-card vera-detail-card--full">
					<h2><?php esc_html_e( 'Durum Güncelle', 'vera-bridge' ); ?></h2>
					<div class="vera-admin-helper-list">
						<p><strong><?php echo esc_html( VERA_Bridge_Statuses::application_label( 'submitted' ) ); ?></strong>: <?php echo esc_html( VERA_Bridge_Statuses::application_next_step( 'submitted' ) ); ?></p>
						<p><strong><?php echo esc_html( VERA_Bridge_Statuses::application_label( 'in_review' ) ); ?></strong>: <?php echo esc_html( VERA_Bridge_Statuses::application_next_step( 'in_review' ) ); ?></p>
						<p><strong><?php echo esc_html( VERA_Bridge_Statuses::application_label( 'profile_preparing' ) ); ?></strong>: <?php echo esc_html( VERA_Bridge_Statuses::application_next_step( 'profile_preparing' ) ); ?></p>
						<p><strong><?php echo esc_html( VERA_Bridge_Statuses::application_label( 'code_ready' ) ); ?></strong>: <?php echo esc_html( VERA_Bridge_Statuses::application_next_step( 'code_ready' ) ); ?></p>
					</div>
					<?php if ( ! $mapping && 'code_ready' === $status ) : ?>
						<div class="vera-inline-warning"><p><?php esc_html_e( 'Uyarı: Başvuru Kod Hazır durumunda fakat henüz VERA mapping yok.', 'vera-bridge' ); ?></p></div>
					<?php endif; ?>
					<?php if ( $mapping && is_array( $mapping_backend ) && ! empty( $mapping_backend['ok'] ) && ! empty( $mapping_backend['exists'] ) && ! empty( $mapping_backend['whatsapp']['linked'] ) && 'active' === ( $mapping_backend['access']['status'] ?? '' ) ) : ?>
						<div class="vera-inline-success"><p><?php esc_html_e( 'Backend erişimi aktif görünüyor; bu mapping artık kullanıcı dashboard özetini besleyebilir.', 'vera-bridge' ); ?></p></div>
					<?php endif; ?>
					<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
						<?php wp_nonce_field( 'vera_update_app_' . $app_id, 'vera_update_nonce' ); ?>
						<input type="hidden" name="action" value="vera_update_application">
						<input type="hidden" name="app_id" value="<?php echo esc_attr( $app_id ); ?>">

						<table class="form-table">
							<tr>
								<th><label for="vera_new_status"><?php esc_html_e( 'Yeni Durum', 'vera-bridge' ); ?></label></th>
								<td>
									<select id="vera_new_status" name="new_status">
										<?php foreach ( VERA_Bridge_Applications::ALLOWED_STATUSES as $st ) : ?>
											<option value="<?php echo esc_attr( $st ); ?>" <?php selected( $status, $st ); ?>><?php echo esc_html( VERA_Bridge_Statuses::application_label( $st ) ); ?></option>
										<?php endforeach; ?>
									</select>
								</td>
							</tr>
							<tr>
								<th><label for="vera_admin_notes"><?php esc_html_e( 'Yönetici Notları', 'vera-bridge' ); ?></label></th>
								<td>
									<textarea id="vera_admin_notes" name="admin_notes" rows="4" cols="50" class="large-text"><?php echo esc_textarea( $app['admin_notes'] ?? '' ); ?></textarea>
								</td>
							</tr>
						</table>

						<p class="submit">
							<button type="submit" class="button button-primary"><?php esc_html_e( 'Başvuruyu Güncelle', 'vera-bridge' ); ?></button>
						</p>
					</form>
				</div>

				<?php if ( $wp_user_id ) : ?>
				<div class="vera-detail-card vera-detail-card--full">
					<h2><?php esc_html_e( 'VERA Mapping', 'vera-bridge' ); ?></h2>
					<?php if ( $mapping ) : ?>
						<div class="vera-mapping-card">
							<table class="widefat">
								<tbody>
									<tr><th><?php esc_html_e( 'VERA User ID', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $mapping['vera_user_id'] ); ?></td></tr>
									<tr><th><?php esc_html_e( 'Mapping Durumu', 'vera-bridge' ); ?></th><td><span class="vera-badge vera-badge--<?php echo esc_attr( sanitize_key( $mapping['mapping_status'] ) ); ?>"><?php echo esc_html( VERA_Bridge_Statuses::mapping_label( $mapping['mapping_status'] ) ); ?></span></td></tr>
									<tr><th><?php esc_html_e( 'Erişim Durumu', 'vera-bridge' ); ?></th><td><span class="vera-badge vera-badge--<?php echo esc_attr( sanitize_key( $mapping['access_state'] ) ); ?>"><?php echo esc_html( VERA_Bridge_Statuses::access_label( $mapping['access_state'] ) ); ?></span></td></tr>
									<tr><th><?php esc_html_e( 'WhatsApp Durumu', 'vera-bridge' ); ?></th><td><span class="vera-badge vera-badge--<?php echo esc_attr( sanitize_key( $mapping['whatsapp_link_state'] ) ); ?>"><?php echo esc_html( VERA_Bridge_Statuses::whatsapp_label( $mapping['whatsapp_link_state'] ) ); ?></span></td></tr>
									<tr><th><?php esc_html_e( 'Bağlı Sağlayıcı (maskeli)', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $mapping['linked_provider_masked'] ?: '—' ); ?></td></tr>
									<tr><th><?php esc_html_e( 'Active Grant ID', 'vera-bridge' ); ?></th><td><?php echo esc_html( VERA_Bridge_Mappings::mask_grant_id( $mapping['active_grant_id'] ?? '' ) ); ?></td></tr>
									<tr><th><?php esc_html_e( 'Updated At', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $mapping['updated_at'] ); ?></td></tr>
								</tbody>
							</table>

							<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" class="vera-mapping-form">
								<?php wp_nonce_field( 'vera_save_mapping', 'vera_mapping_nonce' ); ?>
								<input type="hidden" name="action" value="vera_save_mapping">
								<input type="hidden" name="app_id" value="<?php echo esc_attr( $app_id ); ?>">
								<input type="hidden" name="wp_user_id" value="<?php echo esc_attr( $wp_user_id ); ?>">
								<table class="form-table">
									<tr>
										<th><label for="vera_existing_user_id"><?php esc_html_e( 'VERA User ID', 'vera-bridge' ); ?></label></th>
										<td>
											<input type="text" id="vera_existing_user_id" name="vera_user_id" class="regular-text" value="<?php echo esc_attr( $mapping['vera_user_id'] ); ?>" maxlength="40" pattern="[A-Za-z0-9_-]{1,40}" required>
											<p class="description"><?php esc_html_e( 'Bu değeri değiştirmek açık onay gerektirir.', 'vera-bridge' ); ?></p>
											<label><input type="checkbox" name="confirm_vera_user_id_change" value="1"> <?php esc_html_e( 'Bu WordPress kullanıcısının VERA user ID değerinin değişmesini onaylıyorum.', 'vera-bridge' ); ?></label>
										</td>
									</tr>
									<tr>
										<th><label for="vera_existing_mapping_status"><?php esc_html_e( 'Mapping Durumu', 'vera-bridge' ); ?></label></th>
										<td>
											<select id="vera_existing_mapping_status" name="mapping_status">
												<?php foreach ( VERA_Bridge_Mappings::ALLOWED_MAPPING_STATUSES as $st ) : ?>
													<option value="<?php echo esc_attr( $st ); ?>" <?php selected( $mapping['mapping_status'], $st ); ?>><?php echo esc_html( VERA_Bridge_Statuses::mapping_label( $st ) ); ?></option>
												<?php endforeach; ?>
											</select>
										</td>
									</tr>
								</table>
								<p class="submit">
									<button type="submit" class="button button-primary"><?php esc_html_e( 'Doğrula ve Kaydet', 'vera-bridge' ); ?></button>
								</p>
							</form>

							<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
								<?php wp_nonce_field( 'vera_sync_mapping_' . $wp_user_id, 'vera_sync_nonce' ); ?>
								<input type="hidden" name="action" value="vera_sync_mapping">
								<input type="hidden" name="wp_user_id" value="<?php echo esc_attr( $wp_user_id ); ?>">
								<input type="hidden" name="app_id" value="<?php echo esc_attr( $app_id ); ?>">
								<button type="submit" class="button"><?php esc_html_e( 'Backend’den Senkronize Et', 'vera-bridge' ); ?></button>
							</form>
						</div>
					<?php else : ?>
						<div class="vera-mapping-card">
							<p><?php esc_html_e( 'Bu başvuru için henüz VERA mapping yok. Hedef VERA user ID değerini internal bridge üzerinden doğruladıktan sonra oluşturun.', 'vera-bridge' ); ?></p>
							<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" class="vera-mapping-form">
								<?php wp_nonce_field( 'vera_save_mapping', 'vera_mapping_nonce' ); ?>
								<input type="hidden" name="action" value="vera_save_mapping">
								<input type="hidden" name="app_id" value="<?php echo esc_attr( $app_id ); ?>">
								<input type="hidden" name="wp_user_id" value="<?php echo esc_attr( $wp_user_id ); ?>">
								<table class="form-table">
									<tr>
										<th><label for="vera_new_user_id"><?php esc_html_e( 'VERA User ID', 'vera-bridge' ); ?></label></th>
										<td><input type="text" id="vera_new_user_id" name="vera_user_id" class="regular-text" maxlength="40" pattern="[A-Za-z0-9_-]{1,40}" required></td>
									</tr>
									<tr>
										<th><label for="vera_new_mapping_status"><?php esc_html_e( 'Mapping Durumu', 'vera-bridge' ); ?></label></th>
										<td>
											<select id="vera_new_mapping_status" name="mapping_status">
												<?php foreach ( VERA_Bridge_Mappings::ALLOWED_MAPPING_STATUSES as $st ) : ?>
													<option value="<?php echo esc_attr( $st ); ?>" <?php selected( 'profile_preparing', $st ); ?>><?php echo esc_html( VERA_Bridge_Statuses::mapping_label( $st ) ); ?></option>
												<?php endforeach; ?>
											</select>
										</td>
									</tr>
									<tr>
										<th><?php esc_html_e( 'Fallback', 'vera-bridge' ); ?></th>
										<td><label><input type="checkbox" name="allow_pending_unreachable" value="1"> <?php esc_html_e( 'Backend erişilemezse yalnızca pending_backend_validation kullanılsın.', 'vera-bridge' ); ?></label></td>
									</tr>
								</table>
								<p class="submit">
									<button type="submit" class="button button-primary"><?php esc_html_e( 'Doğrula ve Kaydet', 'vera-bridge' ); ?></button>
								</p>
							</form>
						</div>
					<?php endif; ?>
				</div>
				<?php endif; ?>

				<?php if ( $wp_user_id ) : ?>
				<div class="vera-detail-card vera-detail-card--full">
					<h2><?php esc_html_e( 'Trial Kod Süreci', 'vera-bridge' ); ?></h2>
					<?php if ( ! $mapping ) : ?>
						<div class="vera-inline-warning"><p><?php esc_html_e( 'Trial kodu üretmeden önce bu başvuru için VERA mapping oluşturmalısın.', 'vera-bridge' ); ?></p></div>
					<?php else : ?>
						<table class="widefat">
							<tbody>
								<tr><th><?php esc_html_e( 'VERA User ID', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $mapping['vera_user_id'] ); ?></td></tr>
								<tr><th><?php esc_html_e( 'Mapping Durumu', 'vera-bridge' ); ?></th><td><span class="vera-badge vera-badge--<?php echo esc_attr( sanitize_key( $mapping['mapping_status'] ) ); ?>"><?php echo esc_html( VERA_Bridge_Statuses::mapping_label( $mapping['mapping_status'] ) ); ?></span></td></tr>
								<tr><th><?php esc_html_e( 'Erişim Durumu', 'vera-bridge' ); ?></th><td><span class="vera-badge vera-badge--<?php echo esc_attr( sanitize_key( $mapping['access_state'] ) ); ?>"><?php echo esc_html( VERA_Bridge_Statuses::access_label( $mapping['access_state'] ) ); ?></span></td></tr>
								<tr><th><?php esc_html_e( 'WhatsApp Durumu', 'vera-bridge' ); ?></th><td><span class="vera-badge vera-badge--<?php echo esc_attr( sanitize_key( $mapping['whatsapp_link_state'] ) ); ?>"><?php echo esc_html( VERA_Bridge_Statuses::whatsapp_label( $mapping['whatsapp_link_state'] ) ); ?></span></td></tr>
								<tr><th><?php esc_html_e( 'Bağlı Sağlayıcı (maskeli)', 'vera-bridge' ); ?></th><td><?php echo VERA_Bridge_Security::esc_table_cell( $mapping['linked_provider_masked'] ?: '—' ); ?></td></tr>
							</tbody>
						</table>
						<div class="vera-inline-warning">
							<p><?php esc_html_e( 'Bu özellik staged durumdadır. Gerçek kullanıcıya kod iletmeden önce WEB-1F-B canlı doğrulama tamamlanmalıdır.', 'vera-bridge' ); ?></p>
						</div>

						<?php if ( ! $backend_ok ) : ?>
							<div class="vera-inline-warning"><p><?php esc_html_e( 'Backend code endpointleri şu anda kullanılamıyor. Trial kodu üretimi devre dışı kaldı.', 'vera-bridge' ); ?></p></div>
						<?php elseif ( is_wp_error( $trial_codes ) ) : ?>
							<div class="vera-inline-warning"><p><?php echo esc_html( VERA_Bridge_Client::sanitize_error_message( $trial_codes ) ); ?></p></div>
						<?php else : ?>
							<?php $this->render_trial_code_table( $trial_codes['codes'] ?? [] ); ?>
						<?php endif; ?>

						<?php if ( $can_manage_access ) : ?>
							<?php $this->render_trial_code_action_form( 'application', 0, $app_id, $trial_generation, $backend_ok ); ?>
						<?php endif; ?>
					<?php endif; ?>
				</div>
				<?php endif; ?>
			</div>
		</div>
		<?php
	}

	// -------------------------------------------------------------------------
	// Admin POST: handle application status update
	// -------------------------------------------------------------------------

	public function handle_application_update() {
		if ( ! VERA_Bridge_Security::current_user_can_vera( 'vera_manage_users' ) ) {
			wp_die( esc_html__( 'Access denied.', 'vera-bridge' ) );
		}

		$app_id = isset( $_POST['app_id'] ) ? absint( $_POST['app_id'] ) : 0;
		if ( ! $app_id ) {
			wp_die( esc_html__( 'Invalid application ID.', 'vera-bridge' ) );
		}

		if ( ! isset( $_POST['vera_update_nonce'] ) ||
			! wp_verify_nonce( sanitize_text_field( wp_unslash( $_POST['vera_update_nonce'] ) ), 'vera_update_app_' . $app_id )
		) {
			wp_die( esc_html__( 'Security check failed.', 'vera-bridge' ) );
		}

		$new_status  = sanitize_key( $_POST['new_status'] ?? '' );
		$admin_notes = sanitize_textarea_field( wp_unslash( $_POST['admin_notes'] ?? '' ) );
		$app         = VERA_Bridge_Applications::get_by_id( $app_id );

		$result = VERA_Bridge_Applications::admin_update( $app_id, $new_status, $admin_notes );

		if ( is_wp_error( $result ) ) {
			wp_die( esc_html( $result->get_error_message() ) );
		}

		VERA_Bridge_Audit::log(
			'application_status_updated',
			'application',
			(string) $app_id,
			[
				'new_status'  => $new_status,
				'has_mapping' => ! empty( $app['wp_user_id'] ) ? (bool) VERA_Bridge_Mappings::get_mapping_by_wp_user_id( (int) $app['wp_user_id'] ) : false,
			]
		);

		$redirect_args = [ 'page' => 'vera-bridge-applications', 'app_id' => $app_id, 'vera_updated' => '1' ];
		if ( 'code_ready' === $new_status && ( empty( $app['wp_user_id'] ) || ! VERA_Bridge_Mappings::get_mapping_by_wp_user_id( (int) $app['wp_user_id'] ) ) ) {
			$redirect_args['vera_notice']      = 'Application marked code_ready without an existing VERA mapping.';
			$redirect_args['vera_notice_type'] = 'error';
		}
		$redirect = add_query_arg( $redirect_args, admin_url( 'admin.php' ) );
		wp_safe_redirect( $redirect );
		exit;
	}

	private function get_mapping_redirect_url( $app_id = 0 ) {
		if ( $app_id ) {
			return add_query_arg(
				[
					'page'   => 'vera-bridge-applications',
					'app_id' => absint( $app_id ),
				],
				admin_url( 'admin.php' )
			);
		}

		return add_query_arg( 'page', 'vera-bridge-mappings', admin_url( 'admin.php' ) );
	}

	private function redirect_with_notice( $redirect_base, $message, $type = 'success' ) {
		wp_safe_redirect(
			add_query_arg(
				[
					'vera_notice'      => $message,
					'vera_notice_type' => 'error' === $type ? 'error' : 'success',
				],
				$redirect_base
			)
		);
		exit;
	}

	// -------------------------------------------------------------------------
	// Audit Log page
	// -------------------------------------------------------------------------

	public function render_audit_log_page() {
		if ( ! current_user_can( 'vera_view_audit_logs' ) && ! current_user_can( 'vera_manage_system' ) ) {
			wp_die( esc_html__( 'Access denied.', 'vera-bridge' ) );
		}

		global $wpdb;
		$table = VERA_Bridge_DB::get_table_name( 'vera_audit_logs' );
		// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
		$rows = $wpdb->get_results( "SELECT id, actor_wp_user_id, action, target_type, target_id, created_at FROM `{$table}` ORDER BY id DESC LIMIT 50", ARRAY_A );
		?>
		<div class="wrap vera-bridge-wrap">
			<h1><?php esc_html_e( 'VERA Bridge — Audit Log', 'vera-bridge' ); ?></h1>
			<p class="description"><?php esc_html_e( 'Latest 50 entries. Hashed fields and sensitive metadata are not shown.', 'vera-bridge' ); ?></p>
			<table class="widefat striped">
				<thead>
					<tr>
						<th>ID</th>
						<th><?php esc_html_e( 'Actor WP User', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Action', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Target Type', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Target ID', 'vera-bridge' ); ?></th>
						<th><?php esc_html_e( 'Created At', 'vera-bridge' ); ?></th>
					</tr>
				</thead>
				<tbody>
					<?php if ( empty( $rows ) ) : ?>
						<tr><td colspan="6"><?php esc_html_e( 'No audit log entries yet.', 'vera-bridge' ); ?></td></tr>
					<?php else : ?>
						<?php foreach ( $rows as $row ) : ?>
							<tr>
								<td><?php echo VERA_Bridge_Security::esc_table_cell( $row['id'] ); ?></td>
								<td><?php echo VERA_Bridge_Security::esc_table_cell( $row['actor_wp_user_id'] ?? '—' ); ?></td>
								<td><code><?php echo VERA_Bridge_Security::esc_table_cell( $row['action'] ); ?></code></td>
								<td><?php echo VERA_Bridge_Security::esc_table_cell( $row['target_type'] ?? '—' ); ?></td>
								<td><?php echo VERA_Bridge_Security::esc_table_cell( $row['target_id'] ?? '—' ); ?></td>
								<td><?php echo VERA_Bridge_Security::esc_table_cell( $row['created_at'] ); ?></td>
							</tr>
						<?php endforeach; ?>
					<?php endif; ?>
				</tbody>
			</table>
		</div>
		<?php
	}

	// -------------------------------------------------------------------------
	// Settings page
	// -------------------------------------------------------------------------

	public function render_settings_page() {
		if ( ! VERA_Bridge_Security::current_user_can_vera( 'vera_manage_system' ) ) {
			wp_die( esc_html__( 'Access denied.', 'vera-bridge' ) );
		}

		$current_url             = VERA_Bridge_Client::get_backend_url();
		$trial_generation        = $this->is_trial_code_generation_enabled();

		// phpcs:ignore WordPress.Security.NonceVerification.Recommended
		$saved = isset( $_GET['vera_settings_saved'] ) && '1' === $_GET['vera_settings_saved'];
		// phpcs:ignore WordPress.Security.NonceVerification.Recommended
		$settings_error = isset( $_GET['vera_settings_error'] ) ? sanitize_text_field( wp_unslash( $_GET['vera_settings_error'] ) ) : '';
		// phpcs:ignore WordPress.Security.NonceVerification.Recommended
		$connection_tested = isset( $_GET['vera_connection_tested'] ) && '1' === $_GET['vera_connection_tested'];
		// phpcs:ignore WordPress.Security.NonceVerification.Recommended
		$connection_result = isset( $_GET['vera_connection_result'] ) ? sanitize_key( $_GET['vera_connection_result'] ) : '';
		?>
		<div class="wrap vera-bridge-wrap">
			<h1><?php esc_html_e( 'VERA Bridge — Settings', 'vera-bridge' ); ?></h1>

			<div class="notice notice-info inline">
				<p><?php esc_html_e( 'WEB-1D-A: No secret tokens or credentials in this step. Backend URL must be loopback only.', 'vera-bridge' ); ?></p>
			</div>

			<?php if ( $saved ) : ?>
				<div class="notice notice-success is-dismissible"><p><?php esc_html_e( 'Settings saved.', 'vera-bridge' ); ?></p></div>
			<?php endif; ?>
			<?php if ( $settings_error ) : ?>
				<div class="notice notice-error is-dismissible"><p><?php echo esc_html( $settings_error ); ?></p></div>
			<?php endif; ?>
			<?php if ( $connection_tested ) : ?>
				<div class="notice notice-<?php echo $connection_result === 'ok' ? 'success' : 'warning'; ?> is-dismissible">
					<p><?php esc_html_e( 'Connection test complete:', 'vera-bridge' ); ?> <strong><?php echo esc_html( $connection_result === 'ok' ? 'Reachable' : 'Unreachable' ); ?></strong></p>
				</div>
			<?php endif; ?>

			<h2><?php esc_html_e( 'Backend URL', 'vera-bridge' ); ?></h2>
			<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
				<?php wp_nonce_field( 'vera_save_settings', 'vera_settings_nonce' ); ?>
				<input type="hidden" name="action" value="vera_save_settings">

				<table class="form-table">
					<tr>
						<th><label for="vera_backend_url"><?php esc_html_e( 'Backend URL', 'vera-bridge' ); ?></label></th>
						<td>
							<input type="text" id="vera_backend_url" name="backend_url" value="<?php echo esc_attr( $current_url ); ?>" class="regular-text"
								placeholder="http://127.0.0.1:8787">
							<p class="description"><?php esc_html_e( 'Must be http://127.0.0.1:<port> or http://localhost:<port>. External URLs are rejected.', 'vera-bridge' ); ?></p>
						</td>
					</tr>
					<tr>
						<th><?php esc_html_e( 'Staged Trial-Code UI', 'vera-bridge' ); ?></th>
						<td>
							<label>
								<input type="checkbox" name="enable_trial_code_generation" value="1" <?php checked( $trial_generation ); ?>>
								<?php esc_html_e( 'Staged trial-code oluşturma düğmelerini yönetici ekranlarında etkinleştir', 'vera-bridge' ); ?>
							</label>
							<p class="description"><?php esc_html_e( 'Varsayılan güvenli durum kapalıdır. Canlı kullanıcıya kod iletiminden önce WEB-1F-B canlı doğrulama tamamlanmalıdır.', 'vera-bridge' ); ?></p>
							<p><span class="vera-badge vera-badge--<?php echo esc_attr( $trial_generation ? 'pending_backend_validation' : 'archived' ); ?>"><?php echo esc_html( $trial_generation ? 'Staged / enabled' : 'Staged / disabled' ); ?></span></p>
						</td>
					</tr>
				</table>

				<p class="submit">
					<button type="submit" class="button button-primary"><?php esc_html_e( 'Save Settings', 'vera-bridge' ); ?></button>
				</p>
			</form>

			<h2><?php esc_html_e( 'Test Connection', 'vera-bridge' ); ?></h2>
			<p class="description"><?php esc_html_e( 'Sends a request to the backend bridge-health endpoint.', 'vera-bridge' ); ?></p>
			<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
				<?php wp_nonce_field( 'vera_test_connection', 'vera_test_nonce' ); ?>
				<input type="hidden" name="action" value="vera_test_connection">
				<p class="submit">
					<button type="submit" class="button"><?php esc_html_e( 'Test Connection', 'vera-bridge' ); ?></button>
				</p>
			</form>
		</div>
		<?php
	}

	// -------------------------------------------------------------------------
	// Admin POST: save settings
	// -------------------------------------------------------------------------

	public function handle_save_settings() {
		if ( ! VERA_Bridge_Security::current_user_can_vera( 'vera_manage_system' ) ) {
			wp_die( esc_html__( 'Access denied.', 'vera-bridge' ) );
		}

		if ( ! isset( $_POST['vera_settings_nonce'] ) ||
			! wp_verify_nonce( sanitize_text_field( wp_unslash( $_POST['vera_settings_nonce'] ) ), 'vera_save_settings' )
		) {
			wp_die( esc_html__( 'Security check failed.', 'vera-bridge' ) );
		}

		$backend_url              = sanitize_text_field( wp_unslash( $_POST['backend_url'] ?? '' ) );
		$enable_trial_generation  = ! empty( $_POST['enable_trial_code_generation'] ) ? '1' : '0';
		$redirect                 = add_query_arg( 'page', 'vera-bridge-settings', admin_url( 'admin.php' ) );

		$result = VERA_Bridge_Client::set_backend_url( $backend_url );
		if ( is_wp_error( $result ) ) {
			wp_safe_redirect( add_query_arg( 'vera_settings_error', rawurlencode( $result->get_error_message() ), $redirect ) );
			exit;
		}

		update_option( self::OPTION_ENABLE_TRIAL_CODE_GENERATION, $enable_trial_generation );

		wp_safe_redirect( add_query_arg( 'vera_settings_saved', '1', $redirect ) );
		exit;
	}

	// -------------------------------------------------------------------------
	// Admin POST: test connection
	// -------------------------------------------------------------------------

	public function handle_test_connection() {
		if ( ! VERA_Bridge_Security::current_user_can_vera( 'vera_manage_system' ) ) {
			wp_die( esc_html__( 'Access denied.', 'vera-bridge' ) );
		}

		if ( ! isset( $_POST['vera_test_nonce'] ) ||
			! wp_verify_nonce( sanitize_text_field( wp_unslash( $_POST['vera_test_nonce'] ) ), 'vera_test_connection' )
		) {
			wp_die( esc_html__( 'Security check failed.', 'vera-bridge' ) );
		}

		$client   = VERA_Bridge_Client::get_instance();
		$response = $client->get_bridge_health();
		$result   = ( is_array( $response ) && ! empty( $response['ok'] ) ) ? 'ok' : 'fail';

		VERA_Bridge_Audit::log( 'backend_connection_tested', 'backend', VERA_Bridge_Client::get_backend_url(), [
			'result' => $result,
		] );

		$redirect = add_query_arg( [
			'page'                    => 'vera-bridge-settings',
			'vera_connection_tested'  => '1',
			'vera_connection_result'  => $result,
		], admin_url( 'admin.php' ) );
		wp_safe_redirect( $redirect );
		exit;
	}

	// -------------------------------------------------------------------------
	// Trial code helpers
	// -------------------------------------------------------------------------

	private function maybe_handle_trial_code_request( $context, $app_id = 0 ) {
		if ( 'POST' !== strtoupper( $_SERVER['REQUEST_METHOD'] ?? '' ) ) {
			return null;
		}

		$action = sanitize_key( $_POST['vera_admin_action'] ?? '' );
		if ( 'create_trial_code' !== $action ) {
			return null;
		}

		if ( ! VERA_Bridge_Security::current_user_can_vera( 'vera_manage_access' ) ) {
			wp_die( esc_html__( 'Access denied.', 'vera-bridge' ) );
		}

		$posted_context = sanitize_key( $_POST['context'] ?? '' );
		if ( $posted_context !== $context ) {
			return null;
		}

		$nonce_action = 'application' === $context
			? 'vera_create_trial_code_application_' . absint( $app_id )
			: 'vera_create_trial_code_mapping_' . absint( $_POST['wp_user_id'] ?? 0 );

		if ( ! isset( $_POST['vera_create_trial_code_nonce'] ) ||
			! wp_verify_nonce( sanitize_text_field( wp_unslash( $_POST['vera_create_trial_code_nonce'] ) ), $nonce_action )
		) {
			wp_die( esc_html__( 'Security check failed.', 'vera-bridge' ) );
		}

		return $this->process_trial_code_creation( $context, $app_id );
	}

	private function process_trial_code_creation( $context, $app_id = 0 ) {
		if ( ! $this->is_trial_code_generation_enabled() ) {
			return [
				'type'    => 'error',
				'message' => 'Trial-code üretimi staged ve kapalıdır. Etkinleştirmeden önce WEB-1F-B canlı doğrulaması tamamlanmalıdır.',
			];
		}

		$client = VERA_Bridge_Client::get_instance();

		if ( 'application' === $context ) {
			$app_id = absint( $app_id ?: ( $_POST['app_id'] ?? 0 ) );
			$app    = $app_id ? VERA_Bridge_Applications::get_by_id( $app_id ) : null;
			if ( ! $app ) {
				return [
					'type'    => 'error',
					'message' => 'Application not found.',
				];
			}
			$wp_user_id = absint( $app['wp_user_id'] ?? 0 );
		} else {
			$wp_user_id = absint( $_POST['wp_user_id'] ?? 0 );
			$app        = $wp_user_id ? VERA_Bridge_Applications::get_by_wp_user_id( $wp_user_id ) : null;
			$app_id     = $app ? absint( $app['id'] ) : 0;
		}

		if ( ! $wp_user_id ) {
			return [
				'type'    => 'error',
				'message' => 'Mapped WordPress user is required.',
			];
		}

		$mapping = VERA_Bridge_Mappings::get_mapping_by_wp_user_id( $wp_user_id );
		if ( ! $mapping || empty( $mapping['vera_user_id'] ) ) {
			return [
				'type'    => 'error',
				'message' => 'Create a VERA mapping first.',
			];
		}

		$result = $client->create_trial_code( $mapping['vera_user_id'], $app['email'] ?? '', 30 );
		if ( is_wp_error( $result ) || empty( $result['ok'] ) ) {
			VERA_Bridge_Audit::log(
				'trial_code_create_failed',
				'application',
				(string) ( $app_id ?: $wp_user_id ),
				[
					'app_id'     => $app_id ?: null,
					'wp_user_id' => $wp_user_id,
					'userId'     => $mapping['vera_user_id'],
					'context'    => $context,
					'error'      => VERA_Bridge_Client::sanitize_error_message( $result ),
				]
			);

			return [
				'type'    => 'error',
				'message' => VERA_Bridge_Client::sanitize_error_message( $result ),
			];
		}

		$backend_status = $client->get_user_status( $mapping['vera_user_id'] );
		$new_status     = 'linked';
		$sync_warning   = '';
		if ( empty( $mapping['whatsapp_link_state'] ) || 'linked' !== $mapping['whatsapp_link_state'] ) {
			$new_status = 'code_ready';
		}
		if ( is_array( $backend_status ) && ! empty( $backend_status['ok'] ) ) {
			$backend_link_state = VERA_Bridge_Mappings::map_backend_whatsapp_link_state( $backend_status['whatsapp'] ?? [] );
			$new_status         = 'linked' === $backend_link_state ? 'linked' : 'code_ready';
			$mapping_update_result = VERA_Bridge_Mappings::upsert_mapping(
				$wp_user_id,
				$mapping['vera_user_id'],
				array_merge(
					[ 'mapping_status' => $new_status ],
					VERA_Bridge_Mappings::extract_backend_sync_fields( $backend_status )
				)
			);
		} else {
			$mapping_update_result = VERA_Bridge_Mappings::upsert_mapping(
				$wp_user_id,
				$mapping['vera_user_id'],
				[
					'mapping_status'      => $new_status,
					'access_state'        => $mapping['access_state'] ?? 'unknown',
					'whatsapp_link_state' => $mapping['whatsapp_link_state'] ?? 'unlinked',
					'linked_provider_masked' => $mapping['linked_provider_masked'] ?? null,
					'active_grant_id'     => $mapping['active_grant_id'] ?? null,
				]
			);
		}

		if ( is_wp_error( $mapping_update_result ) ) {
			$sync_warning = ' Mapping status sync failed.';
		}

		if ( $app_id ) {
			$app_update_result = VERA_Bridge_Applications::admin_update( $app_id, 'code_ready', $app['admin_notes'] ?? '' );
			if ( is_wp_error( $app_update_result ) ) {
				$sync_warning .= ' Application status sync failed.';
			}
		}

		VERA_Bridge_Audit::log(
			'trial_code_created',
			'trial_code',
			sanitize_text_field( $result['codeId'] ?? '' ),
			[
				'app_id'        => $app_id ?: null,
				'wp_user_id'    => $wp_user_id,
				'userId'        => $mapping['vera_user_id'],
				'context'       => $context,
				'purpose'       => sanitize_key( $result['purpose'] ?? 'trial_access' ),
				'grantDays'     => absint( $result['grantDays'] ?? 30 ),
				'maskedCode'    => sanitize_text_field( $result['maskedCode'] ?? '' ),
				'codeId'        => sanitize_text_field( $result['codeId'] ?? '' ),
				'mappingStatus' => $new_status,
			]
		);

		return [
			'type'        => 'success',
			'message'     => 'Trial kodu staged modda oluşturuldu. Raw kod WordPress içinde gösterilmez.' . $sync_warning,
			'masked_code' => sanitize_text_field( $result['maskedCode'] ?? '' ),
			'code_id'     => sanitize_text_field( $result['codeId'] ?? '' ),
		];
	}

	private function render_trial_code_notice( $state ) {
		if ( empty( $state ) || empty( $state['type'] ) || empty( $state['message'] ) ) {
			return;
		}
		?>
		<div class="notice notice-<?php echo 'error' === $state['type'] ? 'error' : 'success'; ?>">
			<p><strong><?php echo esc_html( $state['message'] ); ?></strong></p>
			<?php if ( ! empty( $state['masked_code'] ) ) : ?>
				<p><code><?php echo esc_html( $state['masked_code'] ); ?></code></p>
				<p><?php esc_html_e( 'Raw kod WordPress içinde gösterilmez.', 'vera-bridge' ); ?></p>
			<?php endif; ?>
		</div>
		<?php
	}

	private function render_trial_code_summary_cell( $trial_codes, $backend_ok ) {
		if ( ! $backend_ok ) {
			echo '<em>' . esc_html__( 'Backend unavailable', 'vera-bridge' ) . '</em>';
			return;
		}

		if ( is_wp_error( $trial_codes ) ) {
			echo '<em>' . esc_html( VERA_Bridge_Client::sanitize_error_message( $trial_codes ) ) . '</em>';
			return;
		}

		$codes = is_array( $trial_codes['codes'] ?? null ) ? $trial_codes['codes'] : [];
		if ( empty( $codes ) ) {
			echo esc_html__( 'Henüz kod yok.', 'vera-bridge' );
			return;
		}

		foreach ( array_slice( $codes, 0, 3 ) as $code ) {
			$masked = sanitize_text_field( $code['maskedCode'] ?? '—' );
			$status = sanitize_key( $code['status'] ?? 'unknown' );
			$date   = sanitize_text_field( $code['createdAt'] ?? '' );
			?>
			<div style="margin-bottom:6px;">
				<code><?php echo esc_html( $masked ); ?></code>
				<span class="vera-badge vera-badge--<?php echo esc_attr( $status ); ?>"><?php echo esc_html( VERA_Bridge_Statuses::trial_code_label( $status ) ); ?></span>
				<?php if ( $date ) : ?>
					<br><small><?php echo esc_html( $date ); ?></small>
				<?php endif; ?>
			</div>
			<?php
		}

		if ( count( $codes ) > 3 ) {
			echo '<small>' . esc_html( sprintf( '+%d daha', count( $codes ) - 3 ) ) . '</small>';
		}
	}

	private function render_trial_code_table( array $codes ) {
		?>
		<h3><?php esc_html_e( 'Masked Code Metadata', 'vera-bridge' ); ?></h3>
		<table class="widefat striped" style="margin-top:12px;">
			<thead>
				<tr>
					<th><?php esc_html_e( 'Code ID', 'vera-bridge' ); ?></th>
					<th><?php esc_html_e( 'Masked Code', 'vera-bridge' ); ?></th>
					<th><?php esc_html_e( 'Status', 'vera-bridge' ); ?></th>
					<th><?php esc_html_e( 'Created', 'vera-bridge' ); ?></th>
					<th><?php esc_html_e( 'Expires', 'vera-bridge' ); ?></th>
					<th><?php esc_html_e( 'Used', 'vera-bridge' ); ?></th>
					<th><?php esc_html_e( 'Grant', 'vera-bridge' ); ?></th>
				</tr>
			</thead>
			<tbody>
				<?php if ( empty( $codes ) ) : ?>
					<tr><td colspan="7"><?php esc_html_e( 'Henüz trial kodu yok.', 'vera-bridge' ); ?></td></tr>
				<?php else : ?>
					<?php foreach ( $codes as $code ) : ?>
						<?php
						$status = sanitize_key( $code['status'] ?? 'unknown' );
						?>
						<tr>
							<td><?php echo VERA_Bridge_Security::esc_table_cell( $code['codeId'] ?? '—' ); ?></td>
							<td><code><?php echo VERA_Bridge_Security::esc_table_cell( $code['maskedCode'] ?? '—' ); ?></code></td>
							<td><span class="vera-badge vera-badge--<?php echo esc_attr( $status ); ?>"><?php echo esc_html( VERA_Bridge_Statuses::trial_code_label( $status ) ); ?></span></td>
							<td><?php echo VERA_Bridge_Security::esc_table_cell( $code['createdAt'] ?? '—' ); ?></td>
							<td><?php echo VERA_Bridge_Security::esc_table_cell( $code['expiresAt'] ?? '—' ); ?></td>
							<td><?php echo VERA_Bridge_Security::esc_table_cell( $code['usedAt'] ?? '—' ); ?></td>
							<td>
								<?php
								$grant_status = sanitize_text_field( $code['grantStatus'] ?? '' );
								$grant_id     = sanitize_text_field( $code['grantIdMasked'] ?? '' );
								if ( $grant_status ) {
									echo esc_html( $grant_status );
									if ( $grant_id ) {
										echo '<br><small>' . esc_html( $grant_id ) . '</small>';
									}
								} else {
									echo '—';
								}
								?>
							</td>
						</tr>
					<?php endforeach; ?>
				<?php endif; ?>
			</tbody>
		</table>
		<?php
	}

	// -------------------------------------------------------------------------
	// Label helpers
	// -------------------------------------------------------------------------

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

	private function is_trial_code_generation_enabled() {
		return '1' === (string) get_option( self::OPTION_ENABLE_TRIAL_CODE_GENERATION, '0' );
	}

	private function render_readiness_item( $title, $state, $note ) {
		$labels = [
			'ready' => 'Hazır',
			'warn'  => 'Kontrol Gerekli',
			'off'   => 'Kapalı',
		];
		?>
		<div class="vera-readiness-card">
			<div class="vera-readiness-card__header">
				<strong><?php echo esc_html( $title ); ?></strong>
				<span class="vera-readiness-badge vera-readiness-badge--<?php echo esc_attr( $state ); ?>">
					<?php echo esc_html( $labels[ $state ] ?? $state ); ?>
				</span>
			</div>
			<p><?php echo esc_html( $note ); ?></p>
		</div>
		<?php
	}

	private function render_sync_status_badge( array $mapping, $backend_ok ) {
		$status = sanitize_key( $mapping['mapping_status'] ?? 'pending' );

		if ( ! $backend_ok ) {
			$this->print_plain_badge( 'pending_backend_validation', 'Backend kontrolü bekliyor' );
			return;
		}

		if ( in_array( $status, [ 'linked' ], true ) && in_array( sanitize_key( $mapping['access_state'] ?? '' ), [ 'trial_active', 'paid_active' ], true ) ) {
			$this->print_plain_badge( 'linked', 'Senkron ve aktif' );
			return;
		}

		if ( 'pending_backend_validation' === $status ) {
			$this->print_plain_badge( 'pending_backend_validation', 'Backend doğrulaması bekliyor' );
			return;
		}

		$this->print_plain_badge( 'submitted', 'Yerel durum gösteriliyor' );
	}

	private function print_plain_badge( $class, $text ) {
		echo '<span class="vera-badge vera-badge--' . esc_attr( $class ) . '">' . esc_html( $text ) . '</span>';
	}

	private function render_trial_code_action_form( $context, $wp_user_id, $app_id, $enabled, $backend_ok ) {
		$disabled = ! $enabled || ! $backend_ok;
		$action   = 'application' === $context
			? add_query_arg( [ 'page' => 'vera-bridge-applications', 'app_id' => $app_id ], admin_url( 'admin.php' ) )
			: add_query_arg( 'page', 'vera-bridge-mappings', admin_url( 'admin.php' ) );
		$nonce_action = 'application' === $context
			? 'vera_create_trial_code_application_' . $app_id
			: 'vera_create_trial_code_mapping_' . $wp_user_id;
		?>
		<div class="vera-staged-action">
			<p class="vera-staged-action__note"><?php esc_html_e( 'Bu özellik staged durumdadır. Gerçek kullanıcıya kod iletmeden önce WEB-1F-B canlı doğrulama tamamlanmalıdır.', 'vera-bridge' ); ?></p>
			<form method="post" action="<?php echo esc_url( $action ); ?>" style="margin-top:8px;">
				<?php wp_nonce_field( $nonce_action, 'vera_create_trial_code_nonce' ); ?>
				<input type="hidden" name="vera_admin_action" value="create_trial_code">
				<input type="hidden" name="context" value="<?php echo esc_attr( $context ); ?>">
				<?php if ( 'application' === $context ) : ?>
					<input type="hidden" name="app_id" value="<?php echo esc_attr( $app_id ); ?>">
				<?php else : ?>
					<input type="hidden" name="wp_user_id" value="<?php echo esc_attr( $wp_user_id ); ?>">
				<?php endif; ?>
				<button type="submit" class="button button-small <?php echo $disabled ? 'vera-button-disabled' : ''; ?>" <?php disabled( $disabled ); ?>>
					<?php esc_html_e( '30 Günlük Trial Kodu Oluştur', 'vera-bridge' ); ?>
				</button>
			</form>
			<?php if ( ! $enabled ) : ?>
				<p class="vera-staged-action__hint"><?php esc_html_e( 'Ayarlar ekranında staged seçenek açık olmadığı için düğme kapalı.', 'vera-bridge' ); ?></p>
			<?php elseif ( ! $backend_ok ) : ?>
				<p class="vera-staged-action__hint"><?php esc_html_e( 'Backend doğrulanamadığı için düğme kapalı.', 'vera-bridge' ); ?></p>
			<?php endif; ?>
		</div>
		<?php
	}

	private function render_operational_checklist( array $app, $mapping, $mapping_backend, $backend_ok ) {
		$app_status          = sanitize_key( $app['application_status'] ?? 'draft' );
		$mapping_status      = $mapping ? sanitize_key( $mapping['mapping_status'] ?? 'pending' ) : 'pending';
		$whatsapp_state      = $mapping ? sanitize_key( $mapping['whatsapp_link_state'] ?? 'unlinked' ) : 'unlinked';
		$access_state        = $mapping ? sanitize_key( $mapping['access_state'] ?? 'unknown' ) : 'unknown';
		$backend_exists      = is_array( $mapping_backend ) && ! empty( $mapping_backend['ok'] ) && ! empty( $mapping_backend['exists'] );
		$backend_wa_active   = $backend_exists && ! empty( $mapping_backend['whatsapp']['linked'] );
		$backend_access_live = $backend_exists && 'active' === sanitize_key( $mapping_backend['access']['status'] ?? '' );

		$this->render_checklist_item( 'Başvuru formu alındı mı?', 'draft' !== $app_status, 'Başvuru kaydı mevcut.' );
		$this->render_checklist_item( 'VERA userId mapping var mı?', ! empty( $mapping['vera_user_id'] ), $mapping ? 'Eşleştirme kaydı bulundu.' : 'Eşleştirme henüz yok.' );
		$this->render_checklist_item( 'Backend status doğrulandı mı?', $backend_exists, $backend_ok ? ( $backend_exists ? 'Backend kullanıcı kaydı doğrulandı.' : 'Backend kullanıcı doğrulaması bekliyor.' ) : 'Backend health şu anda doğrulanamadı.' );
		$this->render_checklist_item( 'Kod hazır mı?', in_array( $app_status, [ 'code_ready' ], true ) || in_array( $mapping_status, [ 'code_ready', 'linked' ], true ), 'Başvuru veya mapping kod hazırlık aşamasına gelmiş olmalı.' );
		$this->render_checklist_item( 'WhatsApp bağlantısı aktif mi?', $backend_wa_active || 'linked' === $whatsapp_state, $backend_wa_active || 'linked' === $whatsapp_state ? 'WhatsApp bağlantısı aktif görünüyor.' : 'WhatsApp aktivasyonu henüz tamamlanmadı.' );
		$this->render_checklist_item( 'Access aktif mi?', $backend_access_live || in_array( $access_state, [ 'trial_active', 'paid_active' ], true ), $backend_access_live || in_array( $access_state, [ 'trial_active', 'paid_active' ], true ) ? 'Erişim aktif.' : 'Erişim henüz aktif değil.' );
	}

	private function render_checklist_item( $label, $done, $note ) {
		$state_label = $done ? 'Tamam' : 'Bekliyor';
		$state_class = $done ? 'linked' : 'pending_backend_validation';
		?>
		<div class="vera-checklist__item">
			<span class="vera-badge vera-badge--<?php echo esc_attr( $state_class ); ?>"><?php echo esc_html( $state_label ); ?></span>
			<div>
				<strong><?php echo esc_html( $label ); ?></strong>
				<p><?php echo esc_html( $note ); ?></p>
			</div>
		</div>
		<?php
	}
}
