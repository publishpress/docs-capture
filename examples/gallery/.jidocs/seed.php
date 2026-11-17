<?php
/**
 * Demo content for MetaSlider Gallery's how-to captures. Runs inside WordPress after the plugins are active.
 * The last line printed must be a JSON object of named references.
 */

require_once ABSPATH . 'wp-admin/includes/image.php';

$uploads = wp_upload_dir();
$colors = [[231, 76, 60], [52, 152, 219], [46, 204, 113], [155, 89, 182], [241, 196, 15], [26, 188, 156]];
$image_ids = [];

foreach ($colors as $i => [$r, $g, $b]) {
    $image = imagecreatetruecolor(1200, 800);
    imagefill($image, 0, 0, imagecolorallocate($image, $r, $g, $b));
    $size = 300 + $i * 40;
    imagefilledellipse($image, 600, 400, $size, $size, imagecolorallocate($image, 255, 255, 255));

    $file = $uploads['path'] . '/demo-' . ($i + 1) . '.jpg';
    imagejpeg($image, $file, 85);

    $id = wp_insert_attachment([
        'post_mime_type' => 'image/jpeg',
        'post_title' => 'Demo image ' . ($i + 1),
        'post_status' => 'inherit',
    ], $file, 0, true);
    if (is_wp_error($id)) {
        throw new RuntimeException('Could not insert demo image: ' . $id->get_error_message());
    }
    wp_update_attachment_metadata($id, wp_generate_attachment_metadata($id, $file));
    $image_ids[] = $id;
}

$gallery_id = (new \MetaSlider\Lightbox\MetaSliderLightboxGallery())->createGalleryFromImages($image_ids, [], 'Demo gallery');
if (!$gallery_id || is_wp_error($gallery_id)) {
    throw new RuntimeException('Could not create the demo gallery.');
}

// A fresh site shows an email opt-in popup over the editor.
update_user_option(1, 'metaslider_lightbox_optin_status', 'no', true);

echo json_encode(['gallery.basic' => $gallery_id]), "\n";
