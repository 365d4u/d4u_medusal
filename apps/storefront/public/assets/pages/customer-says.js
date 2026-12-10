// Helpful button functionality for review list page
        document.addEventListener('DOMContentLoaded', function() {
            // Video preview click handler
            document.querySelectorAll('.video-preview').forEach(preview => {
                preview.addEventListener('click', function() {
                    const videoSrc = this.dataset.videoSrc;
                    const videoHtml = `
                        <video controls autoplay width="320" height="240" playsinline style="width: 100%; height: 150px; object-fit: cover;">
                            <source src="${videoSrc}" type="video/mp4">
                        </video>
                    `;
                    this.parentElement.innerHTML = videoHtml;
                });
            });
            const helpfulButtons = document.querySelectorAll('.custom365d-reviews-page .helpful-button');
            helpfulButtons.forEach(button => {
                button.addEventListener('click', function() {
                    const reviewId = this.dataset.reviewId;
                    const isHelpful = this.classList.contains('helpful');
                    // Toggle helpful state
                    if (isHelpful) {
                        this.classList.remove('helpful');
                        this.textContent = '👍 Helpful';
                    } else {
                        this.classList.add('helpful');
                        this.textContent = '👍 Helpful';
                    }
                    // Update helpful count
                    const countElement = this.nextElementSibling;
                    const currentCount = parseInt(countElement.textContent) || 0;
                    const newCount = isHelpful ? currentCount - 1 : currentCount + 1;
                    countElement.textContent = newCount + ' found this helpful';
                });
            });
            // Star rating functionality
            const starRating = document.getElementById('star-rating');
            if (starRating) {
                const stars = starRating.querySelectorAll('.star');
                const ratingInput = document.getElementById('review_rating');
                let currentRating = 0;
                stars.forEach((star, index) => {
                    star.addEventListener('click', function() {
                        currentRating = parseInt(this.dataset.rating);
                        ratingInput.value = currentRating;
                        updateStars();
                    });
                    star.addEventListener('mouseenter', function() {
                        const hoverRating = parseInt(this.dataset.rating);
                        highlightStars(hoverRating);
                    });
                });
                starRating.addEventListener('mouseleave', function() {
                    updateStars();
                });
                function updateStars() {
                    stars.forEach((star, index) => {
                        if (index < currentRating) {
                            star.classList.add('active');
                        } else {
                            star.classList.remove('active');
                        }
                    });
                }
                function highlightStars(rating) {
                    stars.forEach((star, index) => {
                        if (index < rating) {
                            star.classList.add('preview');
                        } else {
                            star.classList.remove('preview');
                        }
                    });
                }
            }
            // File upload preview functionality
            const fileInput = document.getElementById('review_media');
            const mediaPreview = document.getElementById('media-preview');
            const previewItems = document.getElementById('preview-items');
            const mediaUpload = document.querySelector('.media-upload');
            let selectedFiles = [];
            // File validation function
            function validateFiles(files) {
                const maxSize = 104857600; // 100MB
                const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp', 
                                     'video/mp4', 'video/webm', 'video/quicktime', 'video/x-msvideo', 'video/x-ms-wmv'];
                const validFiles = [];
                files.forEach(file => {
                    // Check file size
                    if (file.size > maxSize) {
                        alert(`File "${file.name}" is too large (${formatFileSize(file.size)}). Maximum allowed size is 100MB.`);
                        return;
                    }
                    // Check file type
                    if (!allowedTypes.includes(file.type)) {
                        alert(`File "${file.name}" has an unsupported type (${file.type}). Please use images or videos.`);
                        return;
                    }
                    validFiles.push(file);
                });
                return validFiles;
            }
            if (fileInput) {
                fileInput.addEventListener('change', function(e) {
                    const files = Array.from(e.target.files);
                    const validFiles = validateFiles(files);
                    if (validFiles.length !== files.length) {
                        alert('Some files were rejected due to size or type restrictions.');
                    }
                    selectedFiles = validFiles;
                    updatePreview();
                });
            }
            // Drag and drop functionality
            if (mediaUpload) {
                mediaUpload.addEventListener('dragover', function(e) {
                    e.preventDefault();
                    mediaUpload.classList.add('dragover');
                });
                mediaUpload.addEventListener('dragleave', function(e) {
                    e.preventDefault();
                    mediaUpload.classList.remove('dragover');
                });
                mediaUpload.addEventListener('drop', function(e) {
                    e.preventDefault();
                    mediaUpload.classList.remove('dragover');
                    const files = Array.from(e.dataTransfer.files);
                    const validFiles = validateFiles(files);
                    if (validFiles.length > 0) {
                        selectedFiles = [...selectedFiles, ...validFiles];
                        updateFileInput();
                        updatePreview();
                        // Show success feedback
                        showUploadFeedback('Files added successfully!', 'success');
                    }
                    if (validFiles.length !== files.length) {
                        alert('Some files were rejected due to size or type restrictions.');
                    } else {
                        showUploadFeedback('Please select valid image or video files.', 'error');
                    }
                });
            }
            function updatePreview() {
                if (selectedFiles.length === 0) {
                    mediaPreview.style.display = 'none';
                    return;
                }
                mediaPreview.style.display = 'block';
                previewItems.innerHTML = '';
                selectedFiles.forEach((file, index) => {
                    const previewItem = document.createElement('div');
                    previewItem.className = 'preview-item';
                    previewItem.innerHTML = `
                        <div class="preview-content">
                            ${getFilePreview(file)}
                            <div class="file-info">
                                <div class="file-name">${file.name}</div>
                                <div class="file-size">${formatFileSize(file.size)}</div>
                            </div>
                        </div>
                        <button type="button" class="remove-file-btn" onclick="removeFile(${index})">×</button>
                    `;
                    previewItems.appendChild(previewItem);
                });
            }
            function getFilePreview(file) {
                if (file.type.startsWith('image/')) {
                    return `<img decoding="async" src="${URL.createObjectURL(file)}" alt="Preview" class="preview-image">`;
                } else if (file.type.startsWith('video/')) {
                    return `<video src="${URL.createObjectURL(file)}" playsinline class="preview-video" muted></video>`;
                } else {
                    return `<div class="preview-icon">📄</div>`;
                }
            }
            function formatFileSize(bytes) {
                if (bytes === 0) return '0 Bytes';
                const k = 1024;
                const sizes = ['Bytes', 'KB', 'MB', 'GB'];
                const i = Math.floor(Math.log(bytes) / Math.log(k));
                return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
            }
            // Global functions for file management
            window.removeFile = function(index) {
                selectedFiles.splice(index, 1);
                updateFileInput();
                updatePreview();
            };
            window.clearAllFiles = function() {
                selectedFiles = [];
                updateFileInput();
                updatePreview();
            };
            function updateFileInput() {
                const dt = new DataTransfer();
                selectedFiles.forEach(file => dt.items.add(file));
                fileInput.files = dt.files;
            }
            function showUploadFeedback(message, type) {
                // Remove existing feedback
                const existingFeedback = document.querySelector('.upload-feedback');
                if (existingFeedback) {
                    existingFeedback.remove();
                }
                // Create feedback element
                const feedback = document.createElement('div');
                feedback.className = `upload-feedback ${type}`;
                feedback.textContent = message;
                // Add to upload area
                mediaUpload.appendChild(feedback);
                // Auto remove after 3 seconds
                setTimeout(() => {
                    if (feedback.parentNode) {
                        feedback.remove();
                    }
                }, 3000);
            }
            // Form submission is now handled by external reviews.js file
            // This prevents duplicate AJAX calls
        });
;
window.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('video').forEach(video => {
    video.setAttribute('preload', 'none');
  });
});
